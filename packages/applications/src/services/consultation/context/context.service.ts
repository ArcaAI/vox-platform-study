import {
  AiDeploymentKind,
  AudioRecordingFactory,
  AudioRecordingRepository,
  ConsultationEntity,
  ConsultationRepository,
  TagRepository,
  type ContextItemVersionEntity,
  CorePrisma,
  CoreUnitOfWorkService,
  ContextItemEntity,
  ContextItemFactory,
  ContextItemRepository,
  ContextItemSource,
  ContextItemType,
  ContextItemVersionFactory,
  ContextItemVersionRepository,
  generateId,
  MediaRepository,
  NamedEntityFactory,
  NamedEntityRepository,
  ResourceStatusType,
  ResourceType,
  SummaryMetaEntity,
  SummaryMetaFactory,
  SummaryMetaRepository,
  SysEventType,
} from '@arcaai/domains';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { BaseService, assertParentInScope, encryptPhiFields, parseStorageUri } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { IBlobStorageService, deriveThumbnailKey } from '../../baseServices/storage';
import { IUsageLedgerService } from '../../usageLedger';
import { IConsultationContextSchemaService, type ValidatedContextPayload } from '../../consultation-context-schema';
import { buildLlmUsageInputFromTokenCounts } from '../summary/text-usage';
import { contentCounters, stampContentCounters } from '../shared/contentCounters';
import { AppendContextVersionInput, IContextService } from './IContextService';
import { IConsultationLifecycleGate, IConsultationLifecycleGateToken } from '../lifecycle/IConsultationLifecycleService';
import { ITranscriptRecordService, ITranscriptRecordServiceToken } from '../transcript-record/ITranscriptRecordService';
import { AMBIENT_TRANSACTION_CLS_KEY } from '../transcript-record/transcript-record.keys';
import { ContextDtoMapper, ResolvedMediaUrl } from './context.dto.mapper';
import { readExternalSyncByVersion } from '../external-sync/external-sync.tags';
import type { ConsultationNoteSyncResponse, ExternalSyncEntryResponse } from '../external-sync/dto/external-sync.dto';
import { ConsultationPipelineEvent, ContextAddedPayload, ContextRemovedPayload } from '../events';
import {
  AddAudioRecordingRequest,
  AddContextRequest,
  AddNamedEntitiesRequest,
  AddRawSummaryRequest,
  AggregateNamedEntityItem,
  AggregateNerResponse,
  AggregateNerSource,
  AudioRecordingResponse,
  CONTEXT_CONTENT_MAX_LENGTH,
  ContextFiltersDto,
  ContextItemResponse,
  ContextItemVersionResponse,
  NamedEntityResponse,
  PaginatedContextItemResponse,
  SummaryMetaResponse,
  UpdateContextRequest,
  VersionDiffResponse,
} from './dto';

/**
 * Context item types that trigger a `ConsultationPipelineEvent.ContextAdded`
 * fan-out. Originally scoped to the live-documentation watcher (Clinical
 * Workflow Playground WS2) — human-authored notes / attachments only.
 *
 * Widened (loop event plane) to also cover TRANSCRIPT and the tenant-declared
 * STRUCTURED primitive: the context bus the (future) consultation
 * loop subscribes to needs transcripts and derived context to re-enter it.
 * Existing consumers
 * (`LiveDocumentationService`, `OcrEnrichmentProcessor`) each carry their OWN
 * explicit kind filter now, so this widening changes only what reaches the
 * bus — not what either of them acts on.
 */
/**
 * The context kinds that belong to ONE visit: a write that names no encounter is stamped with the
 * consultation's current one. Transcripts are not here — FULL_TRANSCRIPT is consultation-wide, and
 * a transcript segment is stamped by its own writer.
 */
const ENCOUNTER_SCOPED_TYPES = new Set<ContextItemType>([
  ContextItemType.STRUCTURED,
  ContextItemType.CASE_NOTE,
  ContextItemType.WORKNOTE,
  ContextItemType.PRE_SUMMARY,
  ContextItemType.ATTACHMENT,
]);

const LIVE_CONTEXT_TYPES = new Set<ContextItemType>([
  ContextItemType.WORKNOTE,
  ContextItemType.CASE_NOTE,
  ContextItemType.ATTACHMENT,
  ContextItemType.TRANSCRIPT,
  ContextItemType.STRUCTURED,
]);

/**
 * Lifetime of presigned context-attachment download URLs.
 * Mirrors StorageController's `PRESIGNED_GET_EXPIRY_SECONDS` (1h) so links live
 * roughly as long as an admin session view.
 */
const CONTEXT_MEDIA_URL_TTL_SECONDS = 3600;

/**
 * Cap on `ContextAddedPayload.content` — the fuller body threaded to the loop
 * signal so a specialist (`vision.extract_text`, `nlp.extract_entities`) has
 * real text to act on.
 *
 * DECISION — inline, not a `ClaimCheckRef`: the wire body a normal write
 * produces is already bounded by `AddContextRequest.content`'s own
 * `CONTEXT_CONTENT_MAX_LENGTH` (200,000 chars ≈ well under a MB even at 4
 * bytes/char), safely under Temporal's per-payload gRPC ceiling (~2MB, the
 * `ClaimCheckRef` machinery in `apps/harness/.../claim_check.py` exists for
 * payloads ABOVE that line — assembled prompts, generated notes, RAG chunks).
 * A claim-check integration would also require the loop's `contextAdded`
 * SIGNAL HANDLER to resolve the ref — structurally disallowed by its own
 * "never call an activity from a handler" invariant — so genuinely oversized
 * bodies belong to a specialist ACTIVITY
 * fetching from the gateway directly, exactly the pattern `document.extract_text`
 * already uses. Re-using `CONTEXT_CONTENT_MAX_LENGTH` here means this cap
 * never actually truncates a normal add-context write; it only bounds the
 * OCR re-emit path, whose upstream (NLP `/extract`) has no length ceiling of
 * its own.
 */
export const LOOP_SIGNAL_CONTENT_MAX_LENGTH = CONTEXT_CONTENT_MAX_LENGTH;

@Injectable()
export class ContextService extends BaseService implements IContextService {
  constructor(
    private readonly contextItemRepository: ContextItemRepository,
    private readonly contextItemVersionRepository: ContextItemVersionRepository,
    private readonly audioRecordingRepository: AudioRecordingRepository,
    private readonly summaryMetaRepository: SummaryMetaRepository,
    private readonly namedEntityRepository: NamedEntityRepository,
    private readonly consultationRepository: ConsultationRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // Vault-Transit field encryption for `content`.
    // Optional + @Inject so legacy/direct-construction tests (which don't wire
    // the @Global SecretsService) still work, mirroring ApiKeyService /
    // StorageAccessKeyService. When absent, `content` is left unpersisted
    // (there is no plaintext column).
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // Storage-resolved media URLs for context attachments.
    // Optional + @Inject so the many direct-construction tests that don't wire
    // storage still work (mirrors the SecretsService pattern above); when
    // absent, attachments simply carry no resolved `url`. Both are provided by
    // CoreDatabaseModule / the @Global storage module in the NestJS runtime.
    @Optional() @Inject(MediaRepository) private readonly mediaRepository?: MediaRepository,
    @Optional() @Inject(IBlobStorageService) private readonly blobStorage?: IBlobStorageService,
    // Records the bare inputTokens/outputTokens
    // `addRawSummary` receives (this write path makes NO TEXT call of its
    // own). Optional + trailing so existing positional fixtures keep
    // compiling; absent ⇒ the SummaryMeta persists unmetered.
    @Optional() @Inject(IUsageLedgerService) private readonly usageLedgerService?: IUsageLedgerService,
    // This is the DOMAINS `CoreUnitOfWorkService` (its `runInTransaction` is
    // the one production callers actually use — see the outbox drainer /
    // sttInternal.service.ts / AgentTrajectoryService / ComprehensiveSummary-
    // Processor precedent), NOT the identically-named, unwired class under
    // `services/baseServices`. Optional + trailing so existing positional
    // fixtures keep compiling.
    @Optional() private readonly unitOfWorkService?: CoreUnitOfWorkService,
    // The tenant-declared context-schema plane. Optional +
    // @Inject + TRAILING, like every injection above it, so the many
    // direct-construction fixtures keep compiling and so a write that names
    // no `kindKey` is genuinely untouched by this ticket. When a write DOES
    // name a kind and this is absent, the write FAILS CLOSED (see
    // `resolveContextKind`) — silently accepting an unvalidated clinical
    // payload is not an option in a PHI system.
    @Optional()
    @Inject(IConsultationContextSchemaService)
    private readonly contextSchemaService?: IConsultationContextSchemaService,
    // The consultation content lock (approved / closed ⇒ 409). Optional + trailing; absent,
    // edits are not lifecycle-gated (direct-construction fixtures).
    @Optional()
    @Inject(IConsultationLifecycleGateToken)
    private readonly lifecycleGate?: IConsultationLifecycleGate,
    // Derives the FULL_TRANSCRIPT version when a transcript segment is edited.
    @Optional()
    @Inject(ITranscriptRecordServiceToken)
    private readonly transcriptRecord?: ITranscriptRecordService,
    // TASK-1103 (OD-5) — optional + trailing. Reads the EMR-sync tags of note versions
    // (`ContextItemVersionResponse.externalSync`, list `noteSync`). Absent ⇒ `externalSync: []`.
    @Optional() private readonly tagRepository?: TagRepository,
  ) {
    super(eventEmitter, clsService, ResourceType.ContextItem);
  }

  private readonly logger = new Logger(ContextService.name);

  /**
   * Dual-write: encrypt the entity's plaintext `content` into
   * `encryptedContent` / `contentKeyVersion` (Vault Transit `hope-phi`) before
   * persistence, via the shared env-gated guard: a soft no-op in dev/test, but
   * fail-closed (throws) in staging/prod (SECRETS_PROVIDER=vault) so a populated
   * `content` is never persisted plaintext-only. There is no plaintext
   * column; reads decrypt the ciphertext only.
   */
  private async encryptContent(entity: ContextItemEntity): Promise<void> {
    await encryptPhiFields(
      this.secretsService,
      'ContextItem content',
      () => this.contextItemRepository.encryptContentIntoEntity(entity, this.secretsService!),
      this.logger,
    );
  }

  /**
   * Encrypt-on-write for the sibling clinical models persisted by
   * this service (ContextItemVersion snapshots, SummaryMeta provenance,
   * NamedEntity spans). Mirrors {@link encryptContent}: a soft no-op in dev/test,
   * fail-closed (throws) in staging/prod (SECRETS_PROVIDER=vault).
   */
  private async encryptBestEffort(label: string, run: () => Promise<void>): Promise<void> {
    await encryptPhiFields(this.secretsService, label, run, this.logger);
  }

  /**
   * The ONE seam through which every context write consults the
   * tenant-declared context schema. `addContext` and `updateContext` both go
   * through it, so a rule can never be present on one write path and missing
   * on the other.
   *
   * Three outcomes, in order:
   *
   *  1. **No `kindKey`** → `null`, and the caller behaves exactly as it did
   *     before this ticket. This is the regression guarantee: the schema
   *     plane is opt-in PER WRITE, so no clinician in any tenant depends on
   *     an admin having configured a schema.
   *  2. **`payload` without `kindKey`** → 400. There would be nothing to
   *     validate it against, and silently persisting an unvalidated clinical
   *     JSON blob is the failure mode this whole ticket exists to prevent.
   *  3. **`kindKey` present** → delegate to
   *     `IConsultationContextSchemaService.validateContextPayload`, which
   *     resolves the PINNED version (never the latest) and returns the
   *     canonicalised content plus the version id to stamp on the row.
   *
   * FAIL-CLOSED when a kind is named and the schema service is not wired: an
   * unvalidated payload must never reach the database because a module was
   * mis-assembled or a fixture under-constructed.
   */
  private async resolveContextKind(
    kindKey: string | undefined,
    payload: Record<string, unknown> | undefined,
    consultationId: string,
    contextSchemaVersionId?: string,
  ): Promise<ValidatedContextPayload | null> {
    if (!kindKey) {
      if (payload !== undefined) {
        throw new BadRequestException('`payload` requires `kindKey` — there is no declared kind to validate it against.');
      }
      return null;
    }

    if (!this.contextSchemaService) {
      throw new BadRequestException('Tenant-defined context kinds are not available in this deployment; omit `kindKey` to add context without one.');
    }

    const departmentId = await this.resolveConsultationDepartmentId(consultationId);

    return this.contextSchemaService.validateContextPayload({
      kindKey,
      payload,
      contextSchemaVersionId,
      departmentId,
    });
  }

  /**
   * The consultation's department, used to pick a DEPARTMENT-scoped schema
   * over the tenant default. Best-effort: a lookup failure must not fail a
   * clinical write, it just means the tenant-scoped default is used.
   */
  private async resolveConsultationDepartmentId(consultationId: string): Promise<string | undefined> {
    try {
      const consultation = await this.consultationRepository.findById(consultationId);
      return consultation?.departmentId ?? undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve the loop cascade `depth` for a write that names
   * `derivedFromContextItemId`. A human/API-originated write (no lineage
   * declared) is depth 0 — the overwhelming majority of calls never reach
   * the `try` below. Best-effort, like `resolveConsultationDepartmentId`
   * above: a missing/cross-tenant/malformed parent reference degrades to
   * depth 0 rather than failing the write — lineage bookkeeping must never
   * block persisting clinical content.
   */
  private async resolveCascadeDepth(derivedFromContextItemId: string | undefined, tenantId: string): Promise<number> {
    if (!derivedFromContextItemId) return 0;
    try {
      const parent = await this.contextItemRepository.findById(derivedFromContextItemId);
      if (parent.tenantId !== tenantId) return 0;
      const parentMeta = parent.metaData as Record<string, unknown> | undefined;
      const parentDepth = typeof parentMeta?.loopDepth === 'number' ? (parentMeta.loopDepth as number) : 0;
      return parentDepth + 1;
    } catch {
      return 0;
    }
  }

  /**
   * The encounter a new item is written into: the one the caller names (never one the
   * consultation has not reached — 400), else the current one for an encounter-scoped kind, else
   * none.
   */
  private encounterSeqFor(
    consultation: { currentEncounterSeq?: number | null },
    type: ContextItemType,
    requested: number | undefined,
  ): number | undefined {
    const current = consultation.currentEncounterSeq ?? undefined;
    if (requested !== undefined) {
      if (current !== undefined && requested > current) {
        throw new BadRequestException(`Encounter ${requested} does not exist yet; the consultation is at encounter ${current}.`);
      }
      return requested;
    }
    return ENCOUNTER_SCOPED_TYPES.has(type) ? current : undefined;
  }

  // ============================================
  // Context Item CRUD
  // ============================================

  /**
   * Add context item to consultation.
   *
   * @param contextSchemaVersionId the schema version the CALLER
   *   built against (threaded from the `X-Context-Schema-Version` request
   *   header). Ignored entirely when `request.kindKey` is absent — K7: a
   *   write that names no kind consults nothing regardless of this header.
   *   When present alongside a `kindKey`, it wins over the tenant's current
   *   pin, so a client on an older schema version validates against THAT
   *   version rather than being silently upgraded (or broken) by a publish
   *   that landed after the client was built.
   */
  async addContext(consultationId: string, request: AddContextRequest, contextSchemaVersionId?: string): Promise<ContextItemResponse> {
    const tenantId = this.tenantId;
    const userId = this.requestUserId;

    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }

    // (audit C-3) — verify the parent consultation lives in
    // the caller's tenant. `assertParentInScope` throws
    // `NotFoundException` for both missing-parent and cross-tenant cases
    // so the response never reveals the existence of a foreign-tenant
    // consultation.
    const consultation = await assertParentInScope(this.consultationRepository, consultationId, tenantId);
    const encounterSeq = this.encounterSeqFor(consultation, request.type, request.encounterSeq);

    // Resolve the tenant-declared kind when the write names one.
    //
    // The ticket spec placed this call "after the metadata merge and before
    // `encryptContent`". The operative half of that instruction is BEFORE
    // `encryptContent` — the validated, canonicalised payload has to be what
    // gets encrypted — and this position satisfies it strictly. It sits
    // EARLIER than the letter of the spec for one concrete reason: a
    // STRUCTURED payload BECOMES the item's `content`, so both the
    // content-required guard immediately below and the factory call have to
    // see it. Doing it later would mean rejecting a valid STRUCTURED write
    // for having no `content`, then patching the entity after construction.
    // Nothing in validation reads `metadata`, so its position relative to the
    // metadata merge is immaterial.
    //
    // A write that names NO kind returns null here and every line after this
    // behaves exactly as it did before the ticket — the header parameter is
    // read by `resolveContextKind` only once a `kindKey` is present (K7).
    const validatedKind = await this.resolveContextKind(request.kindKey, request.payload, consultationId, contextSchemaVersionId);
    const effectiveContent = validatedKind?.content ?? request.content;

    // A compatibility SIGNAL only (never changes what was
    // validated or persisted): the caller pinned an old version that is now
    // BREAKING relative to the tenant's current pin. Surfaced as a log for
    // operability; the write proceeds exactly as validated.
    if (validatedKind?.versionSkew === 'BREAKING') {
      this.logger.warn({
        message: 'Context write validated against a schema version that is now BREAKING relative to the tenant’s current pin',
        reason: 'context_schema_version_skew',
        consultationId,
        kindKey: validatedKind.kindKey,
        contextSchemaVersionId: validatedKind.contextSchemaVersionId,
      });
    }

    // Validate content for non-media types
    const isMediaType = request.type === ContextItemType.AUDIO_RECORDING || request.type === ContextItemType.ATTACHMENT;
    if (!isMediaType && !effectiveContent) {
      throw new BadRequestException('Content is required for non-media types');
    }

    // Cascade depth (loop event plane). Only resolved when the
    // caller declares lineage via `derivedFromContextItemId`; a normal write
    // (the overwhelming majority) never touches this and stays depth 0.
    const depth = await this.resolveCascadeDepth(request.derivedFromContextItemId, tenantId);

    const contextItem = ContextItemFactory.CreateContextItem({
      tenantId,
      consultationId,
      type: request.type,
      source: request.source ?? ContextItemSource.USER,
      content: effectiveContent,
      // TASK-999 (D-3(a)) — measured HERE, from the plaintext this method already holds, because
      // `encryptContent` a few lines down is the last moment anything can. This is the single
      // chokepoint for every text write on the business plane: CASE_NOTE, TRANSCRIPT, WORKNOTE,
      // PRE_SUMMARY, STRUCTURED and ATTACHMENT all reach the factory through here. A media item
      // with no body counts nothing and the columns stay NULL — "never measured", not zero.
      ...(contentCounters(effectiveContent) ?? {}),
      mediaId: request.mediaId,
      dnaWritingStyleId: request.dnaWritingStyleId,
      kindKey: validatedKind?.kindKey,
      contextSchemaVersionId: validatedKind?.contextSchemaVersionId,
      ...(encounterSeq !== undefined ? { encounterSeq } : {}),
      createdBy: userId ?? undefined,
    });

    // Clinical Workflow Playground (WS5) — persist optional free-form metadata
    // (e.g. `{ subType: 'LAB_RESULT' }` on ATTACHMENTs). Set before create so it
    // is included in the entity's toObject() payload.
    // `loopDepth` rides the same JSON column, but ONLY when the
    // write declares `derivedFromContextItemId`: a normal write's metaData
    // shape is completely unchanged (every reader treats an absent
    // `loopDepth` as 0).
    if (request.metadata || request.derivedFromContextItemId) {
      contextItem.metaData = {
        ...(request.metadata ?? {}),
        ...(request.derivedFromContextItemId ? { loopDepth: depth } : {}),
      };
    }

    // Encrypt `content` into the ciphertext columns before
    // the first persist (dual-write; plaintext column is retained for the soak).
    await this.encryptContent(contextItem);

    const saved = await this.contextItemRepository.create(contextItem);

    // Create initial version (v1) for audit trail completeness.
    // Media types (AUDIO_RECORDING, ATTACHMENT) are excluded since they have no text content to version.
    if (!isMediaType) {
      const initialVersion = ContextItemVersionFactory.CreateInitialVersion(saved, userId ?? 'system');
      await this.encryptBestEffort('ContextItemVersion', () =>
        this.contextItemVersionRepository.encryptFieldsIntoEntity(initialVersion, this.secretsService!),
      );
      await this.contextItemVersionRepository.create(initialVersion);
    }

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      responsibleEntityId: userId ?? undefined,
      createdAt: saved.createdAt,
      data: { consultationId, type: request.type },
    });

    // Clinical Workflow Playground (WS2) — fan a lightweight ContextAdded event
    // out to the LiveDocumentationService so notes / labs / files added
    // mid-visit are folded into the running live summary. Restricted to the
    // human-authored note/attachment types; TRANSCRIPT already drives the
    // harness pipeline via TranscriptionCreated and AI summaries are not live
    // inputs.
    if (LIVE_CONTEXT_TYPES.has(request.type)) {
      const subType = typeof request.metadata?.subType === 'string' ? (request.metadata.subType as string) : undefined;
      // For uploaded lab/exam files the client extracts the
      // file's text (txt / csv / md / json) into `metadata.extractedText`; thread
      // the real contents into the live summary instead of the "Lab/exam result:
      // <name>" filename label. Falls back to `content` when nothing was extracted.
      const extractedText = typeof request.metadata?.extractedText === 'string' ? (request.metadata.extractedText as string) : undefined;
      const preview = extractedText ?? request.content;
      this.eventEmitter.emit(ConsultationPipelineEvent.ContextAdded, {
        consultationId,
        tenantId,
        userId: userId ?? undefined,
        timestamp: saved.createdAt.toISOString(),
        contextItemId: saved.id,
        contextType: request.type,
        subType,
        contentPreview: preview ? preview.slice(0, 2000) : undefined,
        // Payload completeness for the loop signal: the real kind
        // key (falls back gateway/harness-side to subType/contextType when
        // absent), the cascade depth, and the fuller inline body.
        kindKey: saved.kindKey ?? undefined,
        depth,
        content: preview ? preview.slice(0, LOOP_SIGNAL_CONTENT_MAX_LENGTH) : undefined,
      } satisfies ContextAddedPayload);
    }

    return ContextDtoMapper.toResponse(saved);
  }

  /**
   * Update context item (with versioning).
   *
   * Uses "content-at-version" semantics: each ContextItemVersion record
   * stores the content AS IT IS at that version number. The version record
   * is created AFTER applying the update so it captures the new state.
   */
  async updateContext(contextItemId: string, request: UpdateContextRequest): Promise<ContextItemResponse> {
    const tenantId = this.tenantId;
    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }

    // (audit C-3) — verify the ContextItem being mutated
    // belongs to the caller's tenant before any version snapshot / update.
    const contextItem = await assertParentInScope(this.contextItemRepository, contextItemId, tenantId);
    await this.lifecycleGate?.assertContentWritable(contextItem.consultationId);

    const userId = this.requestUserId ?? 'system';

    // A STRUCTURED edit re-validates through the SAME seam as the
    // create path, against the version the ITEM was written with (not the
    // tenant's current pin): a publish that lands mid-consultation must not
    // make an existing item un-editable. Neither `kindKey` nor
    // `contextSchemaVersionId` is accepted from the request, so a caller
    // cannot re-point an item at a different kind or a different version.
    let validatedContent: string | undefined;
    if (request.payload !== undefined) {
      if (!contextItem.kindKey) {
        throw new BadRequestException('This context item declares no kindKey, so it has no schema to validate a payload against.');
      }
      const validated = await this.resolveContextKind(
        contextItem.kindKey,
        request.payload,
        contextItem.consultationId,
        contextItem.contextSchemaVersionId ?? undefined,
      );
      validatedContent = validated?.content;
    }

    // an EMPTY body is not an edit, it is a deletion, and a
    // `ContextItem` has a first-class one (`deleteContext` → soft delete). The
    // CREATE path already refuses an empty body for a non-media type (see
    // `addContext`: *"Content is required for non-media types"*), and
    // `ContextItemEntity.validate()` states the same invariant structurally —
    // the rule was simply ABSENT here, which is exactly the asymmetry
    // `resolveContextKind`'s contract warns against ("a rule can never be
    // present on one write path and missing on the other").
    //
    // It has to be refused HERE, before `getLatestVersionNumber`, because
    // everything downstream is irreversible: an immutable `ContextItemVersion`
    // row recording the empty body, the `currentVersionNumber` bump, the
    // `updatedBy` stamp. Pre-fix all three committed while `encryptedContent` —
    // the ONLY persisted form of the body — was silently left holding the old
    // text, so the history asserted a deletion that never landed.
    //
    // A media item (`requiresContent` false) legitimately carries no body, so an
    // empty write there is allowed and genuinely CLEARS the ciphertext (the
    // repository half of the fix, in `encryptContentIntoEntity`).
    const newContent = validatedContent !== undefined ? validatedContent : request.content;
    if (newContent !== undefined && !newContent && contextItem.requiresContent) {
      throw new BadRequestException('Content is required for non-media types');
    }

    // Apply changes to the entity first
    if (newContent !== undefined) {
      contextItem.content = newContent;
      // TASK-999 (D-3(a)) — the counters move with the body. Leaving them behind on an edit is
      // worse than never having measured: the telemetry pane would render a confident figure for
      // text that is no longer there, and nothing downstream can check it without a PHI decrypt.
      stampContentCounters(contextItem, newContent);
    }
    if (request.dnaWritingStyleId !== undefined) {
      contextItem.dnaWritingStyleId = request.dnaWritingStyleId;
    }

    // Use DB latest version to avoid stale in-memory version numbers.
    const latestVersionNumber = await this.contextItemVersionRepository.getLatestVersionNumber(contextItemId);
    const newVersionNumber = latestVersionNumber + 1;
    contextItem.currentVersionNumber = newVersionNumber;

    // Create version record with the NEW content (content-at-version semantics)
    const version = ContextItemVersionFactory.CreateUserEditVersion(
      contextItem,
      newVersionNumber,
      userId,
      request.changeSummary ?? 'Content updated',
      undefined,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      request.fieldChanges as any,
    );
    await this.encryptBestEffort('ContextItemVersion', () =>
      this.contextItemVersionRepository.encryptFieldsIntoEntity(version, this.secretsService!),
    );
    await this.contextItemVersionRepository.create(version);

    // Mark for Qdrant re-sync
    contextItem.markQdrantNeedsSync();

    contextItem.updatedBy = userId;

    // Re-encrypt only when `content` actually changed, so
    // metadata-only updates don't rewrite the ciphertext column needlessly.
    // A validated STRUCTURED payload counts — it IS the new content.
    if (request.content !== undefined || validatedContent !== undefined) {
      await this.encryptContent(contextItem);
    }

    // Compare-And-Set against `_version` — the CAS predicate is
    // the `@RequiresIfMatch()`-gated `expectedVersion` folded onto the DTO by
    // the controller. Drift throws `OptimisticConcurrencyException` -> 412.
    const updated = await this.contextItemRepository.updateWithVersion(contextItemId, contextItem, request.expectedVersion);

    // Never surface the ciphertext columns in the audit
    // payload (defense-in-depth; also avoids serialising a raw Buffer into the
    // SysEvent). The plaintext `content` change is unchanged from prior behavior.
    const {
      encryptedContent: _encryptedContent,
      contentKeyVersion: _contentKeyVersion,
      ...auditableChanges
    } = contextItem.changes as Record<string, unknown>;
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      responsibleEntityId: this.requestUserId ?? undefined,
      data: { ...auditableChanges, versionCreated: newVersionNumber },
    });

    return ContextDtoMapper.toResponse(updated);
  }

  /**
   * Append a new version to an item — the write path for corrections, feedback and segment
   * edits. The version row is immutable; the item moves to it. `expectedVersion` is the item's
   * `currentVersionNumber` the caller saw (drift ⇒ 412); a locked consultation ⇒ 409. A
   * TRANSCRIPT_SEGMENT edit also appends the derived FULL_TRANSCRIPT version.
   */
  async appendVersion(input: AppendContextVersionInput): Promise<{ versionNumber: number }> {
    const tenantId = this.tenantId;
    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }

    const contextItem = await assertParentInScope(this.contextItemRepository, input.contextItemId, tenantId);
    await this.lifecycleGate?.assertContentWritable(contextItem.consultationId);

    if (input.expectedVersion !== undefined && input.expectedVersion !== contextItem.currentVersionNumber) {
      throw new OptimisticConcurrencyException('ContextItem', contextItem.id, {
        expectedVersion: input.expectedVersion,
        currentVersion: contextItem.currentVersionNumber,
      });
    }
    if (!input.content && contextItem.requiresContent) {
      throw new BadRequestException('Content is required for non-media types');
    }

    const latestVersionNumber = await this.contextItemVersionRepository.getLatestVersionNumber(contextItem.id);
    const versionNumber = Math.max(latestVersionNumber, contextItem.currentVersionNumber ?? 0) + 1;

    const version = ContextItemVersionFactory.CreateVersion({
      contextItemId: contextItem.id,
      versionNumber,
      tenantId: contextItem.tenantId,
      content: input.content,
      changeReason: input.changeReason ?? input.changeSource,
      changedBy: input.changedBy,
      changeSource: input.changeSource,
    });
    if (input.metaData) version.metaData = input.metaData;
    await this.encryptBestEffort('ContextItemVersion', () =>
      this.contextItemVersionRepository.encryptFieldsIntoEntity(version, this.secretsService!),
    );

    const expectedRowVersion = contextItem.version;
    contextItem.content = input.content;
    stampContentCounters(contextItem, input.content);
    contextItem.currentVersionNumber = versionNumber;
    contextItem.updatedBy = input.changedBy;
    contextItem.markQdrantNeedsSync();
    await this.encryptContent(contextItem);

    const persist = async (tx?: CorePrisma.TransactionClient) => {
      await this.contextItemVersionRepository.create(version, tx);
      await this.contextItemRepository.updateWithVersion(contextItem.id, contextItem, expectedRowVersion, tx);
    };
    // A caller already inside `runInTransaction` (the feedback write) owns the transaction:
    // write through its client, never open a nested one.
    const ambientTx = this.clsService.get(AMBIENT_TRANSACTION_CLS_KEY as never) as CorePrisma.TransactionClient | undefined;
    if (ambientTx) {
      await persist(ambientTx);
    } else if (this.unitOfWorkService) {
      await this.unitOfWorkService.runInTransaction((tx: CorePrisma.TransactionClient) => persist(tx));
    } else {
      await persist();
    }

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: contextItem.id,
      responsibleEntityId: this.requestUserId ?? undefined,
      data: { consultationId: contextItem.consultationId, versionCreated: versionNumber, changeSource: input.changeSource },
    });

    if (contextItem.type === ContextItemType.TRANSCRIPT_SEGMENT && this.transcriptRecord) {
      const derive = this.transcriptRecord.onSegmentEdited(contextItem.id, versionNumber, input.changedBy);
      if (ambientTx) {
        // Inside the caller's transaction the edit is not committed yet; the derivation waits
        // for it, so it must not hold that transaction open.
        void derive.catch((error: unknown) =>
          this.logger.error({
            message: 'context.segment_edit_derivation_failed',
            contextItemId: contextItem.id,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      } else {
        await derive;
      }
    }

    return { versionNumber };
  }

  /**
   * Soft-delete a context item.
   *
   * Removes a note / case-note / work-note / attachment via the base
   * `Repository.softDelete` (sets `resourceStatus = DELETED`). Every
   * `ContextItemRepository` read filters `resourceStatus: ENABLED`, so the
   * item drops out of `getContextItems` and the harness assemble automatically
   * — no hard delete. `assertParentInScope` enforces tenant ownership and
   * throws `NotFoundException` for both missing and cross-tenant items so the
   * response never reveals a foreign-tenant context item.
   */
  async deleteContext(contextItemId: string): Promise<void> {
    const tenantId = this.tenantId;
    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }

    const contextItem = await assertParentInScope(this.contextItemRepository, contextItemId, tenantId);
    await this.lifecycleGate?.assertContentWritable(contextItem.consultationId);

    const userId = this.requestUserId ?? 'system';
    await this.contextItemRepository.softDelete(contextItemId, userId);

    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: contextItemId,
      responsibleEntityId: this.requestUserId ?? undefined,
      data: { consultationId: contextItem.consultationId, type: contextItem.type },
    });

    // Live drop-out. Mirror the `addContext` ContextAdded
    // fan-out: when a live-tracked note/lab/file (WORKNOTE / CASE_NOTE /
    // ATTACHMENT) is removed, signal the LiveDocumentationService so the matching
    // entry leaves the in-flight running summary on the next flush. Other types
    // (TRANSCRIPT, AI summaries) are never folded into the live notes, so they
    // are not announced — matching the add path.
    if (LIVE_CONTEXT_TYPES.has(contextItem.type)) {
      this.eventEmitter.emit(ConsultationPipelineEvent.ContextRemoved, {
        consultationId: contextItem.consultationId,
        tenantId,
        userId: this.requestUserId ?? undefined,
        timestamp: new Date().toISOString(),
        contextItemId,
      } satisfies ContextRemovedPayload);
    }
  }

  // ============================================
  // Audio Recording Methods
  // ============================================

  /**
   * Add audio recording to consultation
   */
  async addAudioRecording(consultationId: string, request: AddAudioRecordingRequest): Promise<ContextItemResponse> {
    const tenantId = this.tenantId;
    const userId = this.requestUserId;

    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }

    // (audit C-3) — verify the parent consultation lives in
    // the caller's tenant before any AudioRecording / container write.
    await assertParentInScope(this.consultationRepository, consultationId, tenantId);

    // Find or create audio recording container
    const audioContainer = await this.findOrCreateAudioContainer(consultationId, tenantId, userId);

    // Get next sequence number
    const sequenceNumber = await this.audioRecordingRepository.getNextSequenceNumber(audioContainer.id);

    // Create audio recording
    const audioRecording = AudioRecordingFactory.CreateWithMetadata(
      tenantId,
      audioContainer.id,
      request.mediaId,
      {
        rawMediaId: request.rawMediaId,
        processedMediaId: request.processedMediaId,
        duration: request.duration,
        format: request.format,
        sampleRate: request.sampleRate,
        channels: request.channels,
        bitrate: request.bitrate,
        language: request.language,
      },
      sequenceNumber,
      request.recordedAt,
    );

    const savedRecording = await this.audioRecordingRepository.create(audioRecording);

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: savedRecording.id,
      responsibleEntityId: userId ?? undefined,
      createdAt: savedRecording.createdAt,
      data: {
        consultationId,
        type: 'AUDIO_RECORDING',
        mediaId: request.mediaId,
        rawMediaId: request.rawMediaId,
        processedMediaId: request.processedMediaId,
      },
    });

    // Return container with recordings
    const result = await this.contextItemRepository.findWithAudioRecordings(audioContainer.id);
    return ContextDtoMapper.toResponse(result!);
  }

  /**
   * Get audio recordings for consultation
   */
  async getAudioRecordings(consultationId: string): Promise<AudioRecordingResponse[]> {
    const containers = await this.contextItemRepository.findAudioRecordings(consultationId);
    const recordings: AudioRecordingResponse[] = [];

    for (const container of containers) {
      const containerRecordings = await this.audioRecordingRepository.findByContextItem(container.id);
      recordings.push(...containerRecordings.map(ContextDtoMapper.toAudioRecordingResponse));
    }

    return recordings;
  }

  // ============================================
  // Summary Methods
  // ============================================

  /**
   * Add raw AI-generated summary
   */
  async addRawSummary(consultationId: string, request: AddRawSummaryRequest): Promise<ContextItemResponse> {
    const tenantId = this.tenantId;
    const userId = this.requestUserId;

    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }

    // (audit C-3) — verify parent consultation lives in the
    // caller's tenant, then verify every ContextItem id captured in the
    // SummaryMeta context arrays. A poisoned `previousSummaryIds`
    // entry pointing into another tenant would otherwise be persisted
    // verbatim and later regurgitated as "context" by chain summarisers.
    // The returned entity also supplies doctorId/departmentId attribution
    // for the usage-ledger row below.
    const consultation = await assertParentInScope(this.consultationRepository, consultationId, tenantId);
    await this.assertContextItemsInTenant(tenantId, request.caseNoteIds);
    await this.assertContextItemsInTenant(tenantId, request.preSummaryIds);
    await this.assertContextItemsInTenant(tenantId, request.previousSummaryIds);

    // Create summary context item
    const contextItem = ContextItemFactory.CreateRawSummary(tenantId, consultationId, request.content, request.dnaWritingStyleId, userId ?? 'system');
    // TASK-999 (D-3(a)) — `CreateRawSummary` takes positional arguments and cannot carry the
    // counters, so they are stamped on the entity instead, before the encrypt below.
    stampContentCounters(contextItem, request.content);
    // The note belongs to the encounter it was written in.
    if (typeof consultation.currentEncounterSeq === 'number') contextItem.encounterSeq = consultation.currentEncounterSeq;

    // Encrypt summary `content` before persist (dual-write).
    await this.encryptContent(contextItem);

    const saved = await this.contextItemRepository.create(contextItem);

    // Create initial version (v1) for the AI-generated summary
    const initialVersion = ContextItemVersionFactory.CreateInitialVersion(saved, userId ?? 'system');
    await this.encryptBestEffort('ContextItemVersion', () =>
      this.contextItemVersionRepository.encryptFieldsIntoEntity(initialVersion, this.secretsService!),
    );
    await this.contextItemVersionRepository.create(initialVersion);

    // Create summary metadata
    const summaryMeta = SummaryMetaFactory.CreateWithContext(
      tenantId,
      saved.id,
      request.aiModelId ?? '',
      request.aiModelVersion ?? '',
      {
        caseNoteIds: request.caseNoteIds,
        preSummaryIds: request.preSummaryIds,
        previousSummaryIds: request.previousSummaryIds,
      },
      request.processingTimeMs,
    );

    // Update with token info
    if (request.inputTokens !== undefined) {
      summaryMeta.inputTokens = request.inputTokens;
    }
    if (request.outputTokens !== undefined) {
      summaryMeta.outputTokens = request.outputTokens;
    }
    if (request.promptVersion) {
      summaryMeta.promptVersion = request.promptVersion;
    }
    if (request.cacheHit !== undefined) {
      summaryMeta.cacheHit = request.cacheHit;
    }
    if (request.qualityScore !== undefined) {
      summaryMeta.qualityScore = request.qualityScore;
    }

    await this.encryptBestEffort('SummaryMeta', () => this.summaryMetaRepository.encryptFieldsIntoEntity(summaryMeta, this.secretsService!));
    await this.persistSummaryMetaWithUsage(summaryMeta, {
      tenantId,
      consultationId,
      doctorId: consultation.doctorId,
      departmentId: consultation.departmentId,
      model: request.aiModelId ?? null,
      inputTokens: request.inputTokens,
      outputTokens: request.outputTokens,
    });

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      responsibleEntityId: userId ?? undefined,
      createdAt: saved.createdAt,
      data: { consultationId, type: ContextItemType.RAW_SUMMARY },
    });

    // Return with summary meta
    const result = await this.contextItemRepository.findWithSummaryMeta(saved.id);
    return ContextDtoMapper.toResponse(result!);
  }

  /**
   * Persist a `SummaryMeta` and, in the SAME transaction, record the bare
   * `inputTokens`/`outputTokens` it carries. `addRawSummary`
   * makes NO TEXT call of its own — the caller already ran the generation and
   * supplied the token counts directly — so there is no real `TextUsageDetail`
   * (no provider, no endpointKind); `buildLlmUsageInputFromTokenCounts`
   * (text-usage.ts) is the honest builder for that shape (never fabricates an
   * `endpointKind`). A freshly generated id keys the row: this write path
   * carries no natural request/task id.
   *
   * TWO deliberate degradations, mirroring `SummaryService`'s treatment:
   *   - No ledger / no unit-of-work wired (legacy positional test fixtures)
   *     ⇒ plain create, unmetered. Metering is additive.
   *   - A metering failure is swallowed; the SummaryMeta is re-created alone.
   */
  private async persistSummaryMetaWithUsage(
    summaryMeta: Parameters<SummaryMetaRepository['create']>[0],
    attribution: {
      tenantId: string;
      consultationId: string;
      doctorId?: string | null;
      departmentId?: string | null;
      model?: string | null;
      inputTokens?: number | null;
      outputTokens?: number | null;
    },
  ): Promise<void> {
    const llmInput = buildLlmUsageInputFromTokenCounts({
      tenantId: attribution.tenantId,
      operation: 'generate',
      requestId: generateId(),
      // No provider identity is known on this write path — the caller's own
      // generation happened outside HOPE's provider infrastructure.
      provider: 'none',
      model: attribution.model ?? null,
      deployment: AiDeploymentKind.CLOUD,
      occurredAt: new Date(),
      inputTokens: attribution.inputTokens,
      outputTokens: attribution.outputTokens,
      consultationId: attribution.consultationId,
      doctorId: attribution.doctorId,
      departmentId: attribution.departmentId,
      // TASK-959 T6 — deliberately NO `device` and NO timing, and this is the ONE emitter on
      // that lane that resolves neither. The other seven pass a device resolved from
      // `IComputeDeviceResolver`; here there is nothing to resolve and nothing honest to time.
      // `provider` is the literal `'none'` and `deployment` a constant `CLOUD` because the
      // generation happened OUTSIDE HOPE's provider infrastructure — the caller ran it and
      // handed over two counts. `AddRawSummaryRequest.processingTimeMs` exists, but it measures
      // the CALLER's engine: recording it here would meter it as the platform's own CPU
      // (§3.2 rule 2 — a non-SELF_HOSTED call's seconds are HOPE's CPU spent calling a vendor),
      // billing the platform for compute it never spent. Absent is the true answer.
    });

    if (!this.usageLedgerService || !this.unitOfWorkService || !llmInput) {
      await this.summaryMetaRepository.create(summaryMeta);
      return;
    }

    try {
      await this.unitOfWorkService.runInTransaction(async (tx: CorePrisma.TransactionClient) => {
        await this.summaryMetaRepository.create(summaryMeta, tx);
        await this.usageLedgerService!.recordUsage(llmInput, tx);
      });
    } catch (error) {
      this.logger.warn({
        message: 'Usage metering failed for addRawSummary; persisting the summary metadata unmetered',
        consultationId: attribution.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      await this.summaryMetaRepository.create(summaryMeta);
    }
  }

  /**
   * Get summary metadata for a context item
   */
  async getSummaryMeta(contextItemId: string): Promise<SummaryMetaResponse | null> {
    const meta = await this.summaryMetaRepository.findByContextItem(contextItemId);
    if (!meta) return null;

    // F-34: re-validate provenance ids against the caller's tenant on read.
    if (this.tenantId) {
      await this.scrubForeignProvenanceIds(this.tenantId, meta);
    }

    return ContextDtoMapper.toSummaryMetaResponse(meta);
  }

  // ============================================
  // Named Entity Methods
  // ============================================

  /**
   * Add named entities from NER
   */
  async addNamedEntities(contextItemId: string, request: AddNamedEntitiesRequest): Promise<NamedEntityResponse[]> {
    const tenantId = this.tenantId;

    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }

    // (audit C-3) — verify the parent ContextItem belongs to
    // the caller's tenant before any NER row is written. Without this
    // check a cross-tenant `contextItemId` would be stamped with the
    // CALLER's tenantId on the new NamedEntity rows, silently moving
    // PHI provenance across the tenancy boundary.
    await assertParentInScope(this.contextItemRepository, contextItemId, tenantId);

    const results: NamedEntityResponse[] = [];

    for (const entityItem of request.entities) {
      const namedEntity = NamedEntityFactory.CreateWithAiModel(
        tenantId,
        contextItemId,
        entityItem.text,
        entityItem.className,
        request.aiModelId ?? '',
        request.aiModelVersion ?? '',
        entityItem.confidence,
        request.processingTimeMs,
        entityItem.normalizedText,
        entityItem.startOffset,
        entityItem.endOffset,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        entityItem.metadata as any,
      );

      await this.encryptBestEffort('NamedEntity', () => this.namedEntityRepository.encryptFieldsIntoEntity(namedEntity, this.secretsService!));
      const saved = await this.namedEntityRepository.create(namedEntity);
      results.push(ContextDtoMapper.toNamedEntityResponse(saved));
    }

    if (results.length > 0) {
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: contextItemId,
        responsibleEntityId: this.requestUserId ?? undefined,
        data: {
          contextItemId,
          entityCount: results.length,
          type: 'NAMED_ENTITY',
        },
      });
    }

    return results;
  }

  /**
   * Get named entities for a context item
   */
  async getNamedEntities(contextItemId: string): Promise<NamedEntityResponse[]> {
    const entities = await this.namedEntityRepository.findByContextItem(contextItemId);
    return entities.map(ContextDtoMapper.toNamedEntityResponse);
  }

  /**
   * Get named entities by class
   */
  async getNamedEntitiesByClass(contextItemId: string, className: string): Promise<NamedEntityResponse[]> {
    const entities = await this.namedEntityRepository.findByClassName(contextItemId, className);
    return entities.map(ContextDtoMapper.toNamedEntityResponse);
  }

  /**
   * Get aggregate named entities across a consultation chain.
   *
   * ENH-1: Aggregate NER endpoint for the consultation workflow.
   * Step 12 requires Doctor A to see "main points and important
   * information detected using NER" across all consultations.
   *
   * When scope=chain, resolves all linked consultations (chain-based
   * + same-day same-patient) and aggregates NER entities from all
   * summaries and transcripts, grouped by entity class.
   *
   * When scope=single, only returns entities from the specified consultation.
   */
  async getAggregateNamedEntities(consultationId: string, scope: 'single' | 'chain'): Promise<AggregateNerResponse> {
    // For scope=single, verify the root
    // consultation lives in the caller's CLS tenant before doing any
    // work. The Prisma `tenantScope` extension already scopes the
    // downstream per-id reads to empty for a foreign-tenant root, so
    // PHI never leaks via `entities` / `sources`, but the
    // `ResourceViewed` broadcast at the end of this method would still
    // fire with the foreign `consultationId` in the payload — a minor
    // signal that distinguishes "valid same-tenant id with no data"
    // from "foreign-tenant id (extension-scoped to empty)".
    //
    // scope=chain is unaffected — `resolveLinkedConsultationIds` already
    // returns [] for foreign-tenant roots (W5.4 contract), and the
    // existing `consultationIds.length === 0` early-return below skips
    // the broadcast in that branch.
    //
    // The `this.tenantId` guard intentionally falls through when CLS is
    // missing: `getAggregateNamedEntities` has no top-level CLS-required
    // check today (unlike the W5.7.7-hoisted Consultation read paths),
    // and this fix is narrowly scoped to the broadcast-side-channel on
    // cross-tenant ids. Hardening the no-CLS posture for this method
    // (e.g. throwing instead of falling through) is deferred to a
    // separate ticket.
    if (scope === 'single' && this.tenantId) {
      const root = await this.consultationRepository.findById(consultationId);
      if (!root || root.tenantId !== this.tenantId) {
        return {
          consultationId,
          scope,
          entities: {},
          totalCount: 0,
          countByClass: {},
          sources: [],
        };
      }
    }

    // Resolve which consultations to include
    let consultationIds: string[];
    if (scope === 'chain') {
      consultationIds = await this.resolveLinkedConsultationIds(consultationId);
    } else {
      consultationIds = [consultationId];
    }

    if (consultationIds.length === 0) {
      return {
        consultationId,
        scope,
        entities: {},
        totalCount: 0,
        countByClass: {},
        sources: [],
      };
    }

    // Fetch consultations with Doctor/Department relations for source metadata
    const consultations = await this.fetchConsultationsWithRelations(consultationIds);
    const consultationMap = new Map(consultations.map((c) => [c.id, c]));

    // Aggregate entities from all summaries and transcripts
    const entityMap: Record<string, AggregateNamedEntityItem[]> = {};
    const sourceConsultationIds = new Set<string>();

    for (const cId of consultationIds) {
      const summaries = await this.contextItemRepository.findSummaries(cId);
      const transcripts = await this.contextItemRepository.findTranscripts(cId);
      const contextItems = [...summaries, ...transcripts];

      for (const item of contextItems) {
        const entities = await this.namedEntityRepository.findByContextItem(item.id);

        for (const entity of entities) {
          const className = entity.className ?? 'UNKNOWN';
          if (!entityMap[className]) {
            entityMap[className] = [];
          }

          // Deduplicate by (text, sourceConsultationId) within the same class
          const alreadyExists = entityMap[className].some((e) => e.text === entity.text && e.sourceConsultationId === cId);
          if (!alreadyExists) {
            entityMap[className].push({
              id: entity.id,
              text: entity.text ?? '',
              displayText: entity.displayText ?? entity.text ?? '',
              normalizedText: entity.normalizedText ?? undefined,
              confidence: entity.confidence ?? undefined,
              isHighConfidence: (entity.confidence ?? 0) >= 0.8,
              sourceConsultationId: cId,
              sourceContextItemId: item.id,
              sourceContextType: item.type ?? undefined,
              aiModelId: entity.aiModelId ?? undefined,
              createdAt: entity.createdAt.toISOString(),
            });
            sourceConsultationIds.add(cId);
          }
        }
      }
    }

    // Build count-by-class
    const countByClass: Record<string, number> = {};
    let totalCount = 0;
    for (const [className, items] of Object.entries(entityMap)) {
      countByClass[className] = items.length;
      totalCount += items.length;
    }

    // Build sources metadata
    const sources: AggregateNerSource[] = [...sourceConsultationIds].map((cId) => {
      const consultation = consultationMap.get(cId);
      return {
        consultationId: cId,
        department: consultation?.Department?.name ?? undefined,
        departmentId: consultation?.departmentId ?? undefined,
        doctor: this.formatDoctorName(consultation),
        doctorId: consultation?.doctorId ?? undefined,
      };
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        consultationId,
        scope,
        totalCount,
        sourceConsultationCount: sourceConsultationIds.size,
        classCount: Object.keys(entityMap).length,
      },
    });

    return {
      consultationId,
      scope,
      entities: entityMap,
      totalCount,
      countByClass,
      sources,
    };
  }

  // ============================================
  // Version History Methods
  // ============================================

  /**
   * TASK-1103 (F-3) — the item named by a version read must be an item of THIS consultation in the
   * caller's tenant: anything else is a 404, answered before any version row is read. Without it a
   * clinician with access to consultation A read B's note versions by putting B's item under A's URL.
   */
  /**
   * TASK-1103 (W2 review) — 404 unless `contextItemId` is an item of `consultationId` in the caller's
   * tenant. The public face of the F-3 binding, for routes outside this service (summary tags).
   */
  async assertContextItemOfConsultation(contextItemId: string, consultationId: string): Promise<void> {
    await this.assertItemOfConsultation(contextItemId, consultationId);
  }

  private async assertItemOfConsultation(contextItemId: string, consultationId: string): Promise<string> {
    const tenantId = this.tenantId;
    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }
    const item = await assertParentInScope(this.contextItemRepository, contextItemId, tenantId);
    if (item.consultationId !== consultationId) {
      throw new NotFoundException('Resource not found');
    }
    return tenantId;
  }

  /** Each version's EMR-sync entries, ONE tag read for all of them (OD-5). */
  private async externalSyncOf(tenantId: string, versions: ContextItemVersionEntity[]): Promise<Map<string, ExternalSyncEntryResponse[]>> {
    return readExternalSyncByVersion(
      this.tagRepository,
      tenantId,
      versions.map((version) => version.id),
    );
  }

  /**
   * Version history of a context item of `consultationId` (newest first), each with `externalSync[]`.
   */
  async getVersionHistory(contextItemId: string, consultationId: string): Promise<ContextItemVersionResponse[]> {
    const tenantId = await this.assertItemOfConsultation(contextItemId, consultationId);
    const versions = await this.contextItemVersionRepository.getVersionHistory(contextItemId);
    const sync = await this.externalSyncOf(tenantId, versions);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { contextItemId, versionCount: versions.length },
    });

    return versions.map((version) => ContextDtoMapper.toVersionResponse(version, sync.get(version.id)));
  }

  /**
   * One version of a context item of `consultationId`; `null` when the item has no such version.
   */
  async getVersion(contextItemId: string, versionNumber: number, consultationId: string): Promise<ContextItemVersionResponse | null> {
    const tenantId = await this.assertItemOfConsultation(contextItemId, consultationId);
    const version = await this.contextItemVersionRepository.getVersion(contextItemId, versionNumber, tenantId);
    if (!version) return null;
    const sync = await this.externalSyncOf(tenantId, [version]);
    return ContextDtoMapper.toVersionResponse(version, sync.get(version.id));
  }

  /**
   * Diff two versions of a context item (summary) of `consultationId`. Returns both version
   * snapshots so the caller (UI `version-diff-panel`) can render the diff.
   *
   * The item must belong to the consultation and the caller's tenant (TASK-1103 F-3) before any
   * version content is returned; otherwise — or for a missing version number — NotFound.
   */
  async diffVersions(contextItemId: string, fromVersion: number, toVersion: number, consultationId: string): Promise<VersionDiffResponse> {
    const tenantId = await this.assertItemOfConsultation(contextItemId, consultationId);

    const [from, to] = await Promise.all([
      this.contextItemVersionRepository.getVersion(contextItemId, fromVersion, tenantId),
      this.contextItemVersionRepository.getVersion(contextItemId, toVersion, tenantId),
    ]);

    if (!from) {
      throw new NotFoundException(`Version ${fromVersion} not found for context item ${contextItemId}`);
    }
    if (!to) {
      throw new NotFoundException(`Version ${toVersion} not found for context item ${contextItemId}`);
    }
    const sync = await this.externalSyncOf(tenantId, [from, to]);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: contextItemId,
      data: { contextItemId, fromVersion, toVersion },
    });

    return {
      contextItemId,
      from: ContextDtoMapper.toVersionResponse(from, sync.get(from.id)),
      to: ContextDtoMapper.toVersionResponse(to, sync.get(to.id)),
    };
  }

  /**
   * TASK-1103 (OD-5) — list `noteSync`: each consultation's current note at its newest version, with
   * that version's EMR-sync entries. Two reads for the whole page (notes, then their tags), never one
   * per row. A consultation without a note is absent from the map.
   */
  async noteSyncForConsultations(consultationIds: string[]): Promise<Map<string, ConsultationNoteSyncResponse>> {
    const bySync = new Map<string, ConsultationNoteSyncResponse>();
    const tenantId = this.tenantId;
    if (!tenantId || consultationIds.length === 0) return bySync;

    const notes = await this.consultationRepository.findLatestNoteVersionRefs(tenantId, consultationIds);
    if (notes.size === 0) return bySync;
    const entries = await readExternalSyncByVersion(
      this.tagRepository,
      tenantId,
      [...notes.values()].map((note) => note.versionId),
    );
    for (const [consultationId, note] of notes) {
      bySync.set(consultationId, {
        contextItemId: note.contextItemId,
        versionNumber: note.versionNumber,
        targets: entries.get(note.versionId) ?? [],
      });
    }
    return bySync;
  }

  // ============================================
  // Query Methods
  // ============================================

  /**
   * Get context items for consultation
   */
  async getContextItems(consultationId: string, filters?: ContextFiltersDto): Promise<ContextItemResponse[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const items = await this.contextItemRepository.findByConsultation(consultationId, filters as any);

    const responses = items.map(ContextDtoMapper.toResponse);
    // Populate accessible (presigned) media URLs so the
    // admin timeline can render image/pdf/audio/file attachments.
    await this.attachMediaUrls(responses);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { consultationId, count: items.length },
    });

    return responses;
  }

  /**
   * Enrich mapped context items with storage-resolved media
   * URLs. No-op unless BOTH the MediaRepository and IBlobStorageService are
   * wired (they are in the NestJS runtime; absent in legacy direct-construction
   * tests). Batches the lookup + presigns per DISTINCT mediaId, so a timeline
   * with N attachments referencing M distinct media costs one findAll + M presigns.
   */
  private async attachMediaUrls(responses: ContextItemResponse[]): Promise<void> {
    if (!this.mediaRepository || !this.blobStorage) {
      return;
    }

    const mediaIds = [...new Set(responses.map((r) => r.mediaId).filter((id): id is string => Boolean(id)))];
    if (mediaIds.length === 0) {
      return;
    }

    const resolved = await this.resolveMediaUrls(mediaIds);
    for (const response of responses) {
      if (!response.mediaId) {
        continue;
      }
      const media = resolved.get(response.mediaId);
      if (media) {
        ContextDtoMapper.applyMediaUrl(response, media);
      }
    }
  }

  /**
   * Resolve a presigned download URL (+ mimeType / image
   * thumbnail) for each distinct mediaId. A media row whose `uri` is not an
   * `s3://bucket/key` URL, or whose presign fails, is skipped (warn-logged) so
   * one bad attachment never fails the whole timeline read.
   */
  private async resolveMediaUrls(mediaIds: string[]): Promise<Map<string, ResolvedMediaUrl>> {
    const resolved = new Map<string, ResolvedMediaUrl>();
    const mediaRepository = this.mediaRepository;
    const blobStorage = this.blobStorage;
    if (!mediaRepository || !blobStorage) {
      return resolved;
    }

    const mediaRows = await mediaRepository.findAll({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      where: { id: { in: mediaIds } } as any,
      limit: mediaIds.length,
      page: 1,
    });

    await Promise.all(
      mediaRows.map(async (media) => {
        const location = parseStorageUri(media.uri);
        if (!location) {
          return;
        }
        try {
          const url = await blobStorage.presignGet({
            bucket: location.bucket,
            key: location.key,
            expiresInSeconds: CONTEXT_MEDIA_URL_TTL_SECONDS,
          });
          const isImage = (media.mimeType ?? '').startsWith('image/');
          resolved.set(media.id, {
            url,
            mimeType: media.mimeType ?? undefined,
            // (thumbnails) — images resolve to the real downscaled
            // `.thumb.webp` derivative generated on upload; pre-existing media
            // with no derivative falls back to the full-size URL.
            thumbnailUrl: isImage ? await this.resolveThumbnailUrl(blobStorage, location, url) : undefined,
          });
        } catch (error) {
          this.logger.warn(`failed to presign media ${media.id} for context timeline: ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );

    return resolved;
  }

  /**
   * (thumbnails) — resolve the presigned URL of an image's downscaled
   * `.thumb.webp` derivative, addressed by the deterministic key convention
   * ({@link deriveThumbnailKey}) the upload path writes. Existence is confirmed
   * via a 1-key prefix list so older media (no derivative) — or any storage
   * failure — falls back to `fullSizeUrl`, preserving current behavior and never
   * surfacing a 404 thumbnail.
   */
  private async resolveThumbnailUrl(
    blobStorage: IBlobStorageService,
    location: { bucket: string; key: string },
    fullSizeUrl: string,
  ): Promise<string> {
    const thumbnailKey = deriveThumbnailKey(location.key);
    try {
      const listing = await blobStorage.listObjects({
        bucket: location.bucket,
        prefix: thumbnailKey,
        maxKeys: 1,
      });
      if (!listing.objects.some((object) => object.key === thumbnailKey)) {
        return fullSizeUrl;
      }
      return await blobStorage.presignGet({
        bucket: location.bucket,
        key: thumbnailKey,
        expiresInSeconds: CONTEXT_MEDIA_URL_TTL_SECONDS,
      });
    } catch {
      return fullSizeUrl;
    }
  }

  /**
   * Get context items for consultation with pagination.
   *
   * F-15: pushes skip/take into the repository query (via the generic
   * `findAll`'s `page`/`limit` → `formatFindAllProps` skip/take translation)
   * instead of fetching EVERY matching row and slicing in memory — a
   * consultation with hundreds of context items previously paid for the
   * whole set on every page. The total `count` is a separate, filter-matched
   * `count()` round trip (same `where` shape, no skip/take) — the house
   * pattern mirrored from `withFormattedPaginatedProps`/`withFormattedCountProps`
   * elsewhere in this package, adapted here since `ContextFiltersDto` is a
   * small typed shape rather than the generic CSV `PaginatedQuery` those
   * helpers deserialize.
   */
  async getContextItemsPaginated(consultationId: string, filters?: ContextFiltersDto): Promise<PaginatedContextItemResponse> {
    const page = filters?.page ?? 1;
    const limit = filters?.limit ?? 50;

    // Mirrors `ContextItemRepository.findByConsultation`'s where shape
    // exactly (consultationId + resourceStatus ENABLED + optional type/source)
    // so behavior is unchanged apart from the pagination push-down.
    const whereFilters = {
      consultationId,
      resourceStatus: ResourceStatusType.ENABLED,
      ...(filters?.type ? { type: filters.type } : {}),
      ...(filters?.source ? { source: filters.source } : {}),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;

    const [pageItems, count] = await Promise.all([
      this.contextItemRepository.findAll({
        filters: whereFilters,
        sort: [{ createdAt: 'asc' }],
        page,
        limit,
      }),
      this.contextItemRepository.count({ filters: whereFilters }),
    ]);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { consultationId, page, limit, count },
    });

    // Same storage-resolved media enrichment as
    // getContextItems, applied to the PAGE slice only so we
    // never presign URLs for items that are not returned. Degrades to a no-op
    // when the storage deps are not wired.
    const responses = pageItems.map(ContextDtoMapper.toResponse);
    await this.attachMediaUrls(responses);

    return {
      data: responses,
      count,
      page,
      limit,
    };
  }

  /**
   * Get shared context from linked consultations.
   *
   * Combines two strategies:
   * 1. Chain-based: follows parentConsultationId links (existing behavior)
   * 2. Date-based: finds ALL consultations for the same (tenantId, patientId, appointmentDate)
   *
   * This ensures cross-department context sharing even when consultations
   * are not linked via parentConsultationId.
   */
  async getSharedContext(consultationId: string): Promise<ContextItemResponse[]> {
    const allIds = await this.resolveLinkedConsultationIds(consultationId);
    if (allIds.length === 0) return [];

    const items = await this.contextItemRepository.findSharedContext(allIds);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { consultationId, sharedFromCount: allIds.length, itemCount: items.length },
    });

    return items.map(ContextDtoMapper.toResponse);
  }

  /**
   * Get transcriptions for consultation (alias for getTranscripts)
   */
  async getTranscriptions(consultationId: string): Promise<ContextItemResponse[]> {
    const items = await this.contextItemRepository.findTranscripts(consultationId);
    return items.map(ContextDtoMapper.toResponse);
  }

  /**
   * Get transcripts for consultation
   */
  async getTranscripts(consultationId: string): Promise<ContextItemResponse[]> {
    return this.getTranscriptions(consultationId);
  }

  /**
   * Get case notes for consultation
   */
  async getCaseNotes(consultationId: string): Promise<ContextItemResponse[]> {
    const items = await this.contextItemRepository.findCaseNotes(consultationId);
    return items.map(ContextDtoMapper.toResponse);
  }

  /**
   * Get worknotes for consultation
   */
  async getWorknotes(consultationId: string): Promise<ContextItemResponse[]> {
    const items = await this.contextItemRepository.findWorknotes(consultationId);
    return items.map(ContextDtoMapper.toResponse);
  }

  /**
   * Get summaries for consultation
   */
  async getSummaries(consultationId: string): Promise<ContextItemResponse[]> {
    const items = await this.contextItemRepository.findSummaries(consultationId);
    return items.map(ContextDtoMapper.toResponse);
  }

  /**
   * Get context item with all relations
   */
  async getContextItemWithRelations(contextItemId: string): Promise<ContextItemResponse | null> {
    const item = await this.contextItemRepository.findWithAllRelations(contextItemId);
    if (!item) return null;

    // F-34: the embedded SummaryMeta relation carries the same provenance
    // arrays as getSummaryMeta — re-validate them here too.
    if (item.SummaryMeta && this.tenantId) {
      await this.scrubForeignProvenanceIds(this.tenantId, item.SummaryMeta);
    }

    return ContextDtoMapper.toResponse(item);
  }

  // ============================================
  // Convenience Methods
  // ============================================

  /**
   * Add transcript
   */
  async addTranscript(consultationId: string, content: string): Promise<ContextItemResponse> {
    return this.addContext(consultationId, {
      type: ContextItemType.TRANSCRIPT,
      source: ContextItemSource.TRANSCRIPTION,
      content,
    });
  }

  /**
   * Add transcription (alias for addTranscript for backward compatibility)
   */
  async addTranscription(consultationId: string, content: string, _structuredData?: Record<string, unknown>): Promise<ContextItemResponse> {
    return this.addTranscript(consultationId, content);
  }

  /**
   * Add case note
   */
  async addCaseNote(consultationId: string, content: string): Promise<ContextItemResponse> {
    return this.addContext(consultationId, {
      type: ContextItemType.CASE_NOTE,
      source: ContextItemSource.USER,
      content,
    });
  }

  /**
   * Add worknote
   */
  async addWorknote(consultationId: string, content: string): Promise<ContextItemResponse> {
    return this.addContext(consultationId, {
      type: ContextItemType.WORKNOTE,
      source: ContextItemSource.USER,
      content,
    });
  }

  /**
   * Add pre-summary (AI-generated summary of case notes)
   * Pre-summaries provide comprehensive context for final summarization
   */
  async addPreSummary(consultationId: string, content: string, dnaWritingStyleId?: string): Promise<ContextItemResponse> {
    return this.addContext(consultationId, {
      type: ContextItemType.PRE_SUMMARY,
      source: ContextItemSource.AI,
      content,
      dnaWritingStyleId,
    });
  }

  /**
   * Add attachment to consultation
   */
  async addAttachment(consultationId: string, content?: string, mediaId?: string): Promise<ContextItemResponse> {
    return this.addContext(consultationId, {
      type: ContextItemType.ATTACHMENT,
      source: ContextItemSource.USER,
      content,
      mediaId,
    });
  }

  /**
   * Get attachments for consultation
   */
  async getAttachments(consultationId: string): Promise<ContextItemResponse[]> {
    const items = await this.contextItemRepository.findAttachments(consultationId);
    return items.map(ContextDtoMapper.toResponse);
  }

  /**
   * Get pre-summaries for consultation
   */
  async getPreSummaries(consultationId: string): Promise<ContextItemResponse[]> {
    // TASK-1092 X11 — the live note's durable snapshot is stored as a PRE_SUMMARY (`subType`
    // LIVE_SOAP_SNAPSHOT) but is the note, not a pre-summary; every other pre-summary reader excludes it.
    const items = (await this.contextItemRepository.findPreSummaries(consultationId)).filter(
      (item) => (item.metaData as Record<string, unknown> | null | undefined)?.subType !== 'LIVE_SOAP_SNAPSHOT',
    );
    return items.map(ContextDtoMapper.toResponse);
  }

  /**
   * Get shared case notes from linked consultations.
   *
   * Uses the same combined chain + date strategy as getSharedContext()
   * to ensure cross-department case note sharing.
   */
  async getSharedCaseNotes(consultationId: string): Promise<ContextItemResponse[]> {
    const allIds = await this.resolveLinkedConsultationIds(consultationId);
    if (allIds.length === 0) return [];

    const items = await this.contextItemRepository.findCaseNotesFromChain(allIds);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: { consultationId, sharedFromCount: allIds.length, itemCount: items.length },
    });

    return items.map(ContextDtoMapper.toResponse);
  }

  // ============================================
  // Private Helper Methods
  // ============================================

  /**
   * Resolve all consultation IDs linked to the given consultation.
   *
   * Combines two strategies and deduplicates:
   * 1. Chain-based — follows parentConsultationId links
   * 2. Date-based — all consultations for the same (tenantId, patientId, appointmentDate)
   *
   * Audit surface for array-input ContextItem reads.
   *
   * Three public methods consume the consultation-ID array returned by this
   * helper and pass it as `ids: string[]` to ContextItemRepository methods:
   *
   *   - `getSharedContext(consultationId)` → findSharedContext(allIds)
   *   - `getSharedCaseNotes(consultationId)` → findCaseNotesFromChain(allIds)
   *   - `getAggregateNamedEntities(consultationId, scope)`
   *       (scope=chain branch via consultationIds[]; scope=single uses [consultationId])
   *
   * The Prisma `tenantScope` extension scopes every repo call that flows
   * through `findMany`/`findFirst`/`findById`/etc., so single-id paths are
   * already covered. The defense-in-depth concern here is
   * `findConsultationChain`: if `parentConsultationId` was ever set
   * cross-tenant by a buggy write (or if the extension
   * is bypassed), the chain array could include foreign-tenant ids.
   * Filter the chain to the caller's CLS tenant BEFORE the downstream
   * repository calls. SUPER_ADMIN bypass is intentionally NOT applied
   * here — these methods compose tenant-scoped per-item data on a hot
   * PHI read path; any cross-tenant visibility for platform admins must
   * be exposed via an explicit method, not a side effect of this helper.
   */
  private async resolveLinkedConsultationIds(consultationId: string): Promise<string[]> {
    const consultation = await this.consultationRepository.findById(consultationId);
    if (!consultation) return [];

    // Defense-in-depth: caller's CLS tenant. Even though `findById`
    // above is tenant-scoped by the Prisma extension and returns null
    // on foreign-tenant, we still need to anchor the downstream filter
    // to a known-safe tenantId. Fail closed (return []) on missing CLS
    // or foreign-tenant root — both are hot read paths where throwing
    // would be over-eager.
    const callerTenantId = this.tenantId;
    if (!callerTenantId) return [];
    if (consultation.tenantId !== callerTenantId) return [];

    // Strategy 1: Chain-based — filtered to caller tenant to defend
    // against pre-W3.1 parentConsultationId poisoning / a defeated
    // extension that returns cross-tenant rows.
    const chain = await this.consultationRepository.findConsultationChain(consultationId);
    const chainIds = chain.filter((c) => c.tenantId === callerTenantId).map((c) => c.id);

    // Strategy 2: Date-based (same patient, same day, any department).
    // Pass `callerTenantId` (from CLS) rather than `consultation.tenantId`
    // so the contract is self-evident even if `consultation.tenantId`
    // is stale from a poisoned write. Filter the response defensively
    // for the same reason.
    const sameDayConsultations = await this.consultationRepository.findByPatientAndDate(
      callerTenantId,
      consultation.patientId,
      consultation.appointmentDate,
    );
    const sameDayIds = sameDayConsultations.filter((c) => c.tenantId === callerTenantId).map((c) => c.id);

    return [...new Set([...chainIds, ...sameDayIds])];
  }

  /**
   * Fetch multiple consultations with Doctor and Department relations.
   *
   * Used by getAggregateNamedEntities to populate source metadata. F-15:
   * fetched in parallel (`Promise.all`) rather than a sequential per-id
   * for-loop — chain lengths here are small (revisit/same-day linkage), so
   * this is a bounded fan-out, not an unbounded one.
   */
  private async fetchConsultationsWithRelations(ids: string[]): Promise<ConsultationEntity[]> {
    const consultations = await Promise.all(ids.map((id) => this.consultationRepository.findWithRelations(id)));
    return consultations.filter((consultation): consultation is ConsultationEntity => !!consultation);
  }

  /**
   * Format doctor name from consultation entity's Doctor relation.
   *
   * Uses the same logic as TimelineService: prefer UserProfile
   * firstName/lastName, fall back to username.
   */
  private formatDoctorName(consultation?: ConsultationEntity | null): string | undefined {
    if (!consultation?.Doctor) return undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const profile = (consultation.Doctor as any).UserProfile;
    if (profile?.firstName || profile?.lastName) {
      return [profile.firstName, profile.lastName].filter(Boolean).join(' ');
    }
    return consultation.Doctor.username ?? undefined;
  }

  /**
   * (audit C-3) — validate every ContextItem id in the given
   * list lives in `tenantId`. Used to scrub the metadata arrays on
   * `addRawSummary` (`caseNoteIds`, `preSummaryIds`, `previousSummaryIds`)
   * which would otherwise persist cross-tenant pointers into SummaryMeta.
   *
   * Skips when the list is empty / undefined. F-15: ONE batched
   * `findAll({ id: { in: ids } })` round trip instead of a sequential
   * per-id `assertParentInScope` chain (N round trips). 404 semantics are
   * preserved exactly: any requested id that is missing OR resolves to a
   * different tenant throws `NotFoundException` (never leaks which case it
   * was, mirroring `assertEqualTenants`'s "Resource not found" message).
   */
  private async assertContextItemsInTenant(tenantId: string, ids?: string[] | null): Promise<void> {
    if (!ids || ids.length === 0) return;
    const uniqueIds = [...new Set(ids)];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const found = await this.contextItemRepository.findAll({ filters: { id: { in: uniqueIds } } as any });
    const byId = new Map(found.map((item) => [item.id, item]));
    for (const id of uniqueIds) {
      const item = byId.get(id);
      if (!item || item.tenantId !== tenantId) {
        throw new NotFoundException('Resource not found');
      }
    }
  }

  /**
   * F-34 — defense-in-depth re-validation of `SummaryMeta`'s provenance id
   * arrays (`caseNoteIds` / `preSummaryIds` / `previousSummaryIds`) on READ.
   *
   * `addRawSummary` already rejects a cross-tenant id at WRITE time
   * (`assertContextItemsInTenant`, throws). This re-checks at read time so a
   * poisoned id introduced by any other path (a bypassed guard, a direct DB
   * write, a future producer) is never re-surfaced to a caller who might
   * dereference it into content later. Unlike the write-side guard, reads
   * must DEGRADE rather than fail: any id that no longer resolves to an
   * in-tenant `ContextItem` is silently dropped (with a structured warning)
   * — a corrupted provenance array must never turn a read into a 500.
   *
   * ONE batched `findAll({ id: { in } })` covers all three arrays combined
   * (mirrors the write-side batching, F-15). Mutates `meta`'s arrays in
   * place; callers pass it straight to `ContextDtoMapper.toSummaryMetaResponse`.
   */
  private async scrubForeignProvenanceIds(tenantId: string, meta: SummaryMetaEntity): Promise<void> {
    const allIds = [...new Set([...meta.caseNoteIds, ...meta.preSummaryIds, ...meta.previousSummaryIds])];
    if (allIds.length === 0) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const found = await this.contextItemRepository.findAll({ filters: { id: { in: allIds } } as any });
    const inTenantIds = new Set(found.filter((item) => item.tenantId === tenantId).map((item) => item.id));

    const filterField = (ids: string[], field: 'caseNoteIds' | 'preSummaryIds' | 'previousSummaryIds'): string[] => {
      const kept = ids.filter((id) => inTenantIds.has(id));
      if (kept.length !== ids.length) {
        this.logger.warn({
          message: 'Dropping foreign-tenant/missing provenance id(s) from SummaryMeta on read',
          summaryMetaId: meta.id,
          field,
          droppedCount: ids.length - kept.length,
        });
      }
      return kept;
    };

    meta.caseNoteIds = filterField(meta.caseNoteIds, 'caseNoteIds');
    meta.preSummaryIds = filterField(meta.preSummaryIds, 'preSummaryIds');
    meta.previousSummaryIds = filterField(meta.previousSummaryIds, 'previousSummaryIds');
  }

  /**
   * Find or create audio recording container for a consultation
   */
  private async findOrCreateAudioContainer(consultationId: string, tenantId: string, userId?: string | null): Promise<ContextItemEntity> {
    const existing = await this.contextItemRepository.findAudioRecordings(consultationId);
    if (existing.length > 0) {
      return existing[0];
    }

    const container = ContextItemFactory.CreateAudioRecording(tenantId, consultationId, userId ?? 'system');

    return this.contextItemRepository.create(container);
  }
}
