import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { ContextItemRepository, ContextItemType, MediaRepository } from '@arcaai/domains';
import { IBlobStorageService } from '../../baseServices/storage';
import {
  assertEqualTenants,
  createWorkerSession,
  encryptPhiFields,
  internalServiceHeaders,
  parseStorageUri,
  resolveInternalAccessToken,
  TENANTLESS,
} from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';
import { CONSULTATION_OCR_ENABLED_KEY } from '../consultation-gates.constants';
import { ConsultationPipelineEvent, ContextAddedPayload } from '../events';
import { LOOP_SIGNAL_CONTENT_MAX_LENGTH } from '../context/context.service';

const PLAIN_TEXT_EXTENSIONS = new Set(['txt', 'text', 'md', 'csv', 'log']);

/** True when the attachment is plain text, by its recorded media type or (for generic types) its extension. */
function isPlainTextAttachment(contentType: string, fileName: string): boolean {
  const ct = contentType.toLowerCase().split(';', 1)[0].trim();
  if (ct.startsWith('text/')) return true;
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  return (ct === '' || ct === 'application/octet-stream') && PLAIN_TEXT_EXTENSIONS.has(ext);
}

/** NLP `/extract` response shape. */
interface NlpExtractResult {
  text: string;
  pageCount: number;
  ocrUsed: boolean;
}

/**
 * OcrEnrichmentProcessor — server-side OCR orchestration.
 *
 * Event-driven heavy-OCR enrichment that needs NO new apps/api route. Reacts to
 * `ConsultationPipelineEvent.ContextAdded`: when the added item is an ATTACHMENT
 * that has a `mediaId` but NO `metaData.extractedText` (i.e. the client-side
 * text-layer extractor found nothing — a scanned/image lab), it:
 *
 *   1. resolves `ContextItem.mediaId` (a `Media` row UUID) to its storage
 *      location — `mediaRepository.findById(mediaId)` → `parseStorageUri(media.uri)`
 *      — and fetches the file bytes from THAT bucket/key via `IBlobStorageService`
 *      (mirrors `ContextService.resolveMediaUrls` /
 *      `TextProxyController.extractAttachmentText`; it must NOT treat `mediaId`
 *      itself as a literal S3 key),
 *   2. calls the NLP `/api/v1/extract` endpoint (PyMuPDF + RapidOCR, in-cluster),
 *   3. persists the result onto `ContextItem.metaData.extractedText`, and
 *   4. re-emits the live `ContextAdded` preview so `LiveDocumentationService`
 *      folds the OCR text into the running summary.
 *
 * The harness `assemble` already reads `metaData.extractedText`, so the
 * authoritative SOAP lights up with no harness change.
 *
 * LOOP GUARD: it only acts when `extractedText` is absent. After step 3 persists
 * it, the re-emitted `ContextAdded` re-fires this handler, which now finds
 * `extractedText` present and no-ops — so there is no re-OCR and no infinite loop.
 *
 * PHI posture: bytes stay in-cluster (tenant bucket → NLP); no third-party
 * egress. Every failure degrades gracefully to the filename-label fallback — it
 * never throws and never blocks the upload.
 *
 * GATE: the `consultation.ocr.enabled` KILL-SWITCH, tier `global-kv`,
 * resolved on EVERY event through `TenantSettingsService` so OCR can be cut
 * without a redeploy when the NLP service is under pressure.
 *
 * ⚠️ THIS DEFAULTS **OFF**, which is a deliberate behaviour change. The
 * `OCR_ENABLED` env flag it replaces defaulted ENABLED (only an explicit falsey
 * string disabled it), and that broke two rules at once: an env var is
 * immutable for the process lifetime, so it could not be cut live; and a
 * kill-switch MUST default OFF for fail-safe rollout — `SettingsRegistry`
 * refuses to assemble a default-ON one. Enabling server-side OCR is now an
 * explicit operator action. With the gate off a scanned attachment degrades to
 * its filename label — exactly what a failed OCR pass already produced.
 */
@Injectable()
export class OcrEnrichmentProcessor {
  private readonly logger = new Logger(OcrEnrichmentProcessor.name);
  private readonly nlpServiceUrl: string;

  constructor(
    @Inject(IBlobStorageService) private readonly blobStorage: IBlobStorageService,
    private readonly contextItemRepository: ContextItemRepository,
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
    private readonly cls: ClsService<IActiveUserContext>,
    // Optional + trailing so existing positional fixtures keep their
    // arity; when wired, the OCR-extracted text is encrypted into
    // `ContextItem.encryptedContent` before persist (F-031).
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // Resolves `ContextItem.mediaId` (a `Media` row UUID) to its
    // actual bucket/key via `Media.uri`. Optional + trailing (mirrors
    // ContextService's `MediaRepository` wiring) so existing positional test
    // fixtures keep compiling; when absent, OCR degrades to a no-op instead
    // of mistreating `mediaId` as a literal S3 key.
    @Optional() @Inject(MediaRepository) private readonly mediaRepository?: MediaRepository,
    // The `consultation.ocr.enabled` kill-switch resolver. Optional +
    // trailing so existing positional fixtures keep their arity; ABSENT ⇒ the
    // gate reads OFF, which is both the fail-safe answer and the descriptor's
    // declared default.
    @Optional() @Inject(TenantSettingsService) private readonly tenantSettings?: TenantSettingsService,
  ) {
    // `NLP_URL` stays `env`: it is TOPOLOGY (where the service lives), which the
    // tier table keeps in env alongside `DATABASE_URL` and the other `*_URL`s.
    this.nlpServiceUrl = this.configService.get<string>('NLP_URL') ?? 'http://localhost:8864';
  }

  /**
   * The live kill-switch. Read PER EVENT, never cached on the instance — a
   * `GlobalSetting` write publishes on `app-settings:invalidate` and this node's
   * next `ContextAdded` sees the new value, with no restart.
   *
   * Synchronous by construction: `resolvePlatform` reads the in-memory settings
   * cache and does no I/O. A backend error propagates rather than being
   * disguised as the default (`SettingFailMode`).
   */
  private get ocrEnabled(): boolean {
    if (!this.tenantSettings) return false;
    return this.tenantSettings.resolvePlatform<boolean>(CONSULTATION_OCR_ENABLED_KEY).value === true;
  }

  /**
   * Encrypt PHI on write through the shared env-gated guard: a soft
   * no-op in dev/test (SECRETS_PROVIDER!=vault) but FAIL-CLOSED (throws) in
   * staging/prod (SECRETS_PROVIDER=vault) instead of persisting plaintext-only.
   */
  private async encryptBestEffort(label: string, run: () => Promise<void>): Promise<void> {
    await encryptPhiFields(this.secretsService, label, run, this.logger);
  }

  @OnEvent(ConsultationPipelineEvent.ContextAdded, { async: true })
  async handleContextAdded(payload: ContextAddedPayload): Promise<void> {
    if (!this.ocrEnabled) return;
    // Only uploaded attachments carry file bytes worth OCR-ing.
    if (payload.contextType !== ContextItemType.ATTACHMENT) return;

    const { consultationId, tenantId, contextItemId } = payload;
    if (!tenantId) {
      this.logger.error({ message: 'ContextAdded (OCR) payload missing tenantId — aborting', consultationId, contextItemId });
      return;
    }

    // EventEmitter2 async handlers run in a microtask that does NOT inherit the
    // caller's AsyncLocalStorage scope — re-establish CLS so the tenantScope Prisma
    // extension scopes the repo reads/writes correctly (mirrors ConsultationEventHandler).
    await this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      this.cls.set('user', createWorkerSession({ userId: payload.userId, tenantId, kind: 'ocr-enrichment' }));

      try {
        const item = await this.contextItemRepository.findById(contextItemId);
        if (!item) return;
        // Defense in depth: the loaded item MUST belong to the event's tenant.
        assertEqualTenants(item, { tenantId });

        const mediaId = item.mediaId;
        if (!mediaId) return; // media-less attachment → nothing to OCR

        // LOOP GUARD: only act when extractedText is absent. A re-fired ContextAdded
        // (from our own re-emit below) finds it present and no-ops here.
        const meta = (item.metaData ?? {}) as Record<string, unknown>;
        const existing = typeof meta.extractedText === 'string' ? meta.extractedText.trim() : '';
        if (existing) return;

        // `mediaId` is a `Media` row UUID, NOT a literal S3 key.
        // Resolve it to its actual bucket/key via the Media row's `uri`
        // (mirrors ContextService.resolveMediaUrls / TextProxyController.extractAttachmentText).
        if (!this.mediaRepository) return; // no media repo wired → nothing to resolve
        const media = await this.mediaRepository.findById(mediaId).catch(() => null);
        if (!media) {
          this.logger.warn({ message: 'OCR: Media row not found — skipping', consultationId, contextItemId, mediaId });
          return;
        }
        const location = parseStorageUri(media.uri);
        if (!location) {
          this.logger.warn({ message: 'OCR: unparseable Media uri — skipping', consultationId, contextItemId, mediaId, uri: media.uri });
          return;
        }

        const bytes = await this.blobStorage.getObject({ bucket: location.bucket, key: location.key });
        const fileName = typeof meta.fileName === 'string' ? meta.fileName : 'upload';
        const contentType = typeof media.mimeType === 'string' ? media.mimeType : '';
        // NLP's extractor handles PDFs and images only; plain text needs no OCR, so
        // read it directly instead of sending it to a service that would refuse it (N5).
        const extracted = isPlainTextAttachment(contentType, fileName)
          ? { text: bytes.toString('utf8'), pageCount: 1, ocrUsed: false }
          : await this.callNlpExtract(bytes, fileName, tenantId, contentType);
        const text = (extracted.text ?? '').trim();
        if (!text) {
          // OCR yielded nothing (truly unreadable scan) → keep the filename label.
          this.logger.debug({ message: 'OCR produced no text — keeping label fallback', consultationId, contextItemId });
          return;
        }

        // Persist metaData.extractedText (merge, preserving subType/fileName).
        item.metaData = { ...meta, extractedText: text };
        // Also fold the OCR text onto the entity's canonical `content` (encrypted
        // below) — readers of the standard ContextItem response (`content`) would
        // otherwise see nothing even after a successful OCR, since metaData is a
        // secondary, harness-only surface (see class doc above).
        item.content = text;
        // Encrypt `content` into `encryptedContent` before
        // persistence — the plaintext `content` column was dropped by the PHI
        // field-encryption migration, so an unencrypted update here would
        // silently lose the OCR'd clinical text at rest (mirrors
        // context.service.ts `encryptContent`).
        await this.encryptBestEffort('ContextItem content', () => this.contextItemRepository.encryptContentIntoEntity(item, this.secretsService!));
        await this.contextItemRepository.update(contextItemId, item);

        // Re-emit the live preview so LiveDocumentationService folds the OCR text
        // into the running summary. The loop guard above makes the re-fire a no-op.
        const subType = typeof meta.subType === 'string' ? (meta.subType as string) : undefined;
        // Carry the same lineage the ORIGINAL ContextAdded emission
        // would have (this is a re-emit for the SAME contextItemId, not a new
        // derived item, so depth is whatever the item's own recorded depth is
        // — 0 for a human-uploaded ATTACHMENT). `content` is capped here
        // because the NLP `/extract` result has no length ceiling of its own
        // (unlike `AddContextRequest.content`, which `context.service.ts`
        // already bounds at the same length).
        const loopDepth = typeof meta.loopDepth === 'number' ? (meta.loopDepth as number) : 0;
        this.eventEmitter.emit(ConsultationPipelineEvent.ContextAdded, {
          consultationId,
          tenantId,
          userId: payload.userId,
          timestamp: new Date().toISOString(),
          contextItemId,
          contextType: payload.contextType,
          subType,
          contentPreview: text.slice(0, 2000),
          kindKey: item.kindKey ?? undefined,
          depth: loopDepth,
          content: text.slice(0, LOOP_SIGNAL_CONTENT_MAX_LENGTH),
        } satisfies ContextAddedPayload);

        this.logger.log({
          message: 'OCR enrichment complete',
          consultationId,
          contextItemId,
          chars: text.length,
          pageCount: extracted.pageCount,
          ocrUsed: extracted.ocrUsed,
        });
      } catch (error) {
        // Never throw out of an @OnEvent handler — degrade to the filename label.
        this.logger.warn({
          message: 'OCR enrichment failed — degrading to filename label',
          consultationId,
          contextItemId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  private async callNlpExtract(bytes: Buffer, fileName: string, tenantId: string, contentType: string): Promise<NlpExtractResult> {
    // Multipart upload — bytes are sent directly so the NLP service never needs
    // storage credentials (keeps the PHI path in-cluster, no third-party egress).
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], contentType ? { type: contentType } : undefined), fileName);

    // Same internal peer-call contract as every other gateway -> python hop
    // (`common/internal-service-headers.ts`): `X-Service-Token` says WHO is calling,
    // `X-Tenant-Id` says WHOSE document this is. Without them NLP answers
    // `nlp.auth.rejected` and the attachment text never reaches the note (TASK-1092 N5).
    // `Content-Type` is dropped: the helper defaults it to JSON, but a multipart body
    // needs the boundary-bearing value axios derives from the FormData itself.
    const { 'Content-Type': _json, ...headers } = internalServiceHeaders({
      serviceToken: await resolveInternalAccessToken(this.secretsService, 'NLP_SERVICE_TOKEN'),
      tenantId,
      tenantlessReason: TENANTLESS.PLATFORM_OPERATOR,
    });

    const response = await this.httpService.axiosRef.post<NlpExtractResult>(`${this.nlpServiceUrl}/api/v1/extract`, form, {
      headers,
      timeout: 120000, // OCR is CPU-bound (~0.9s/scanned page) — allow a generous budget
    });
    return response.data;
  }
}
