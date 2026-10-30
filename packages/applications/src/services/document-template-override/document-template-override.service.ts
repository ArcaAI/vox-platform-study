import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  ConsultationEntity,
  ConsultationRepository,
  ConsultationStatus,
  ContextItemRepository,
  DocumentTemplateAssignmentRepository,
  DocumentTemplateRepository,
  PipelinePolicyScope,
  ResourceStatusType,
  ResourceType,
  SummaryMetaRepository,
  SysEventType,
} from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { BaseService } from '../../common';
import { IActiveUserContext } from '../../interfaces';
import { ConfigResolver } from '../config-resolver/config-resolver.service';
import { latestShownRawSummary } from '../consultation/summary/latest-shown-raw-summary';
import { personalizationSubjectOf } from '../document-template/resolution/personalization-subject';
import { SOAP_NOTE_SLUG } from '../document-template/platform-document-shapes';
import {
  IDocumentTemplateResolutionService,
  IEffectiveDepartmentService,
  IWritingStyleResolutionService,
  PersonalizationErrorCode,
  readDocumentTemplateOverride,
  withDocumentTemplateOverride,
  type PersonalizationSubject,
  type ResolvedConsultationTemplate,
} from '../personalization/contracts';
import { ExpectedNoteTemplateService } from '../consultation/note-composition/expected-note-template.service';
import { LifecycleConflictCode } from '../consultation/lifecycle/lifecycle-errors';
import {
  ConsultationDocumentTemplateResponse,
  ConsultationWritingStyleResponse,
  SelectableDocumentTemplateListResponse,
  SelectableDocumentTemplateResponse,
  type SelectableDocumentTemplateTier,
} from './dto';
import {
  TEMPLATE_CHOICE_NOT_ALLOWED,
  type DocumentTemplateChoiceOptions,
  type DocumentTemplateChoiceResult,
  type IDocumentTemplateOverrideService,
} from './IDocumentTemplateOverrideService';

/** Display name of the built-in floor (`PLATFORM_FALLBACK`), which has no tenant row to name it. */
const BUILT_IN_DEFAULT_NAME = 'SOAP note (built-in)';

const TIER_ORDER: Record<SelectableDocumentTemplateTier, number> = { department: 0, tenant: 1, catalog: 2, default: 3 };

/** The statuses whose content is locked (the approved family); reopen unlocks them (AC-7). */
const LOCKED_STATUSES: ReadonlySet<ConsultationStatus> = new Set([ConsultationStatus.APPROVED, ConsultationStatus.CLOSED_COMPLETE]);

/**
 * TASK-1102 (L-AUTHZ) — see {@link IDocumentTemplateOverrideService}.
 *
 * The three resolver collaborators are the stage-C contract tokens (L-RES, L-DNA, L-WF implement
 * them). They are `@Optional()` like every other consumer of those tokens, and a route that needs
 * one that is not wired answers 503 rather than a guess.
 */
@Injectable()
export class DocumentTemplateOverrideService extends BaseService implements IDocumentTemplateOverrideService {
  private readonly logger = new Logger(DocumentTemplateOverrideService.name);

  constructor(
    private readonly consultationRepository: ConsultationRepository,
    private readonly documentTemplateRepository: DocumentTemplateRepository,
    private readonly assignmentRepository: DocumentTemplateAssignmentRepository,
    private readonly contextItemRepository: ContextItemRepository,
    private readonly summaryMetaRepository: SummaryMetaRepository,
    private readonly configResolver: ConfigResolver,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IEffectiveDepartmentService) private readonly effectiveDepartment?: IEffectiveDepartmentService,
    @Optional() @Inject(IDocumentTemplateResolutionService) private readonly resolution?: IDocumentTemplateResolutionService,
    @Optional() @Inject(IWritingStyleResolutionService) private readonly writingStyle?: IWritingStyleResolutionService,
    // TASK-1102 browser pass: the generation path's resolution (governing workflow tier + visit-branch
    // slug, OD-1 D), so the read route and the sectionKeys check see the template the note will use.
    @Optional() private readonly expectedNoteTemplates?: ExpectedNoteTemplateService,
  ) {
    super(eventEmitter, clsService, ResourceType.Consultation);
  }

  // ── the allowed set ──────────────────────────────────────────────────────────

  async listTenantSelectable(): Promise<SelectableDocumentTemplateListResponse> {
    const tenantId = this.requireTenantId();
    return { data: await this.selectableSet(tenantId, null), departmentId: null, overrideSlug: null };
  }

  async listSelectable(consultationId: string): Promise<SelectableDocumentTemplateListResponse> {
    const consultation = await this.loadOwned(consultationId);
    const departmentId = consultation.departmentId ?? null;
    return {
      data: await this.selectableSet(consultation.tenantId, departmentId),
      departmentId,
      overrideSlug: readDocumentTemplateOverride(consultation.metadata)?.slug ?? null,
    };
  }

  async assertSelectableAtOpen(input: { doctorId: string | null; requestedDepartmentId: string | null; slug: string }): Promise<void> {
    const tenantId = this.requireTenantId();
    // The doctor is known for every caller except a machine identifying them by staff id inside
    // `context`; then only the open itself can resolve them, and the requested department is the
    // best statement of intent until the post-open re-check against the row.
    const departmentId =
      input.doctorId && this.effectiveDepartment
        ? (await this.effectiveDepartment.resolve(tenantId, input.doctorId, input.requestedDepartmentId)).id
        : input.requestedDepartmentId;
    await this.assertSelectable(tenantId, departmentId, input.slug);
  }

  // ── the sticky choice ────────────────────────────────────────────────────────

  async applyChoice(
    consultationId: string,
    slug: string | null | undefined,
    options: DocumentTemplateChoiceOptions,
  ): Promise<DocumentTemplateChoiceResult> {
    if (slug === undefined) return { changed: false };

    // One retry on a concurrent metadata write (dispatch stamping `governingEngine`, say): the
    // compare-and-set is what keeps that marker from being overwritten by this one.
    for (let attempt = 0; ; attempt += 1) {
      const consultation = await this.loadOwned(consultationId);
      try {
        return await this.applyChoiceTo(consultation, slug, options);
      } catch (error) {
        if (error instanceof OptimisticConcurrencyException && attempt === 0) continue;
        throw error;
      }
    }
  }

  private async applyChoiceTo(
    consultation: ConsultationEntity,
    slug: string | null,
    options: DocumentTemplateChoiceOptions,
  ): Promise<DocumentTemplateChoiceResult> {
    // OD-3 row "choice for this consultation": the consultation's doctor only (an API key as that
    // doctor). Administrators may regenerate a note, but they do not pick its template. After the
    // row lookup — this gate varies by row.
    if (options.actingUserId !== undefined && options.actingUserId !== consultation.doctorId) {
      throw new ForbiddenException({
        code: TEMPLATE_CHOICE_NOT_ALLOWED,
        message: "Only the consultation's doctor chooses its document template.",
      });
    }

    // Re-sending the current choice (or clearing an absent one) changes nothing, so it is never a
    // conflict — not even on an approved consultation.
    const current = readDocumentTemplateOverride(consultation.metadata)?.slug ?? null;
    if (current === slug) return { changed: false };

    if (LOCKED_STATUSES.has(consultation.status)) {
      throw new ConflictException({
        code: LifecycleConflictCode.CONSULTATION_APPROVED,
        message: 'The consultation is approved; its document template is locked until it is reopened.',
        status: consultation.status,
      });
    }

    if (slug !== null) await this.assertSelectable(consultation.tenantId, consultation.departmentId ?? null, slug);

    const metadata = withDocumentTemplateOverride(consultation.metadata, slug, options.setBy);
    if (options.sectionKeys?.length) await this.assertSameTemplateAsNote(consultation, slug, metadata);

    const previousVersion = consultation.version;
    consultation.metadata = metadata;
    const saved = await this.consultationRepository.updateWithVersion(consultation.id, consultation, previousVersion);

    // Slugs and ids only (PHI-free).
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: consultation.id,
      resourceType: ResourceType.Consultation,
      data: {
        field: 'documentTemplateOverride',
        documentTemplateSlug: slug,
        previousDocumentTemplateSlug: current,
        previousVersion,
        newVersion: saved.version,
      },
    });
    return { changed: true, version: saved.version, metadata: metadata as Record<string, unknown> };
  }

  /**
   * AC-7: a partial regenerate keeps the other sections of the CURRENT note, so it cannot also
   * change that note's template. The comparison is against the template the change would make
   * effective — the slug itself, or (for a clear) what the chain resolves without the marker.
   * A note stamped before TASK-1102 (no slug), or no note yet, is not a change.
   */
  private async assertSameTemplateAsNote(consultation: ConsultationEntity, slug: string | null, metadataAfter: unknown): Promise<void> {
    const note = await latestShownRawSummary(this.contextItemRepository, consultation.id);
    if (!note) return;
    const stamped = (await this.summaryMetaRepository.findByContextItem(note.id))?.documentTemplateSlug ?? null;
    if (!stamped) return;

    let effective: string | null = slug;
    if (effective === null) {
      if (!this.resolution) {
        this.logger.warn({ message: 'Template resolver not wired; partial-regenerate template check skipped', consultationId: consultation.id });
        return;
      }
      effective = (await this.resolveAsGeneration(consultation, metadataAfter)).slug;
    }
    if (effective === stamped) return;

    throw new ConflictException({
      code: PersonalizationErrorCode.TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE,
      message: `The note was written with template '${stamped}'. Changing it to '${effective}' regenerates the whole note: omit \`sectionKeys\`.`,
      stampedDocumentTemplateSlug: stamped,
      documentTemplateSlug: effective,
    });
  }

  // ── read routes ──────────────────────────────────────────────────────────────

  async getResolvedTemplate(consultationId: string): Promise<ConsultationDocumentTemplateResponse> {
    const consultation = await this.loadOwned(consultationId);
    const resolved = await this.resolveAsGeneration(consultation);
    return {
      slug: resolved.slug,
      name: resolved.name ?? null,
      versionNumber: resolved.versionNumber ?? null,
      documentTemplateVersionId: resolved.documentTemplateVersionId ?? null,
      resolvedFrom: resolved.resolvedFrom,
      resolvedVia: resolved.resolvedVia,
      matchedVisitTypeKey: resolved.matchedVisitTypeKey ?? null,
      visitTypeKey: resolved.visitTypeKey,
      overrideSlug: resolved.overrideSlug ?? null,
      enforced: resolved.enforced === true,
    };
  }

  async getWritingStyle(consultationId: string): Promise<ConsultationWritingStyleResponse> {
    const consultation = await this.loadOwned(consultationId);
    const resolver = this.wired(this.writingStyle, 'Writing-style resolution');
    // OD-13: the two real gates decide WHETHER, the tiers decide WHICH profile.
    const ctx = { tenantId: consultation.tenantId, departmentId: consultation.departmentId ?? null, doctorId: consultation.doctorId ?? null };
    const [style, redaction] = await Promise.all([
      this.configResolver.resolveEffectiveDnaStyleEnabled(ctx),
      this.configResolver.resolveEffectiveDnaRedactionEnabled(ctx),
    ]);
    const resolved = await resolver.resolveWritingStyle(this.subjectOf(consultation), { styleOn: style.effective, redactionOn: redaction.effective });
    // Booleans only: the texts are PHI-derived and never leave through a read route.
    return {
      resolvedFrom: resolved.resolvedFrom,
      profileKind: resolved.profileKind ?? null,
      profileId: resolved.profileId ?? null,
      styleApplied: typeof resolved.styleText === 'string' && resolved.styleText.length > 0,
      rulesApplied: typeof resolved.rulesText === 'string' && resolved.rulesText.length > 0,
    };
  }

  // ── internals ────────────────────────────────────────────────────────────────

  private async assertSelectable(tenantId: string, departmentId: string | null, slug: string): Promise<void> {
    const set = await this.selectableSet(tenantId, departmentId);
    if (set.some((entry) => entry.slug === slug)) return;
    throw new BadRequestException({
      code: PersonalizationErrorCode.TEMPLATE_NOT_SELECTABLE,
      message: `'${slug}' is not a template this consultation may use. Pick one from GET consultations/:id/document-templates/selectable.`,
      documentTemplateSlug: slug,
    });
  }

  /**
   * AC-7 allowed set: the department's bindings ∪ the tenant's bindings ∪ the servable catalog ∪
   * the built-in default. A binding naming a template that is no longer servable offers nothing.
   */
  private async selectableSet(tenantId: string, departmentId: string | null): Promise<SelectableDocumentTemplateResponse[]> {
    const [templates, bindings] = await Promise.all([
      this.documentTemplateRepository.findAll({ filters: { tenantId, resourceStatus: ResourceStatusType.ENABLED } }),
      this.assignmentRepository.findCandidates(tenantId, { doctorId: null, departmentId }),
    ]);

    const boundAt = (tier: 'department' | 'tenant', slug: string): string[] =>
      bindings
        .filter((row) =>
          tier === 'department'
            ? row.scope === PipelinePolicyScope.DEPARTMENT && departmentId !== null && row.scopeId === departmentId
            : row.scope === PipelinePolicyScope.TENANT,
        )
        .filter((row) => row.documentTemplateSlug === slug)
        .map((row) => row.visitTypeKey ?? '')
        .sort();

    const entries: SelectableDocumentTemplateResponse[] = (templates ?? [])
      .filter((template) => template.isServable)
      .map((template) => {
        const department = boundAt('department', template.slug);
        const tenant = boundAt('tenant', template.slug);
        const tier: SelectableDocumentTemplateTier = department.length ? 'department' : tenant.length ? 'tenant' : 'catalog';
        return {
          slug: template.slug,
          name: template.name ?? null,
          tier,
          visitTypeKeys: tier === 'department' ? department : tier === 'tenant' ? tenant : [],
          isTenantDefault: template.isDefault === true,
        };
      });

    if (!entries.some((entry) => entry.slug === SOAP_NOTE_SLUG)) {
      entries.push({ slug: SOAP_NOTE_SLUG, name: BUILT_IN_DEFAULT_NAME, tier: 'default', visitTypeKeys: [], isTenantDefault: false });
    }

    return entries.sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || (a.name ?? a.slug).localeCompare(b.name ?? b.slug));
  }

  /** The subject both resolvers take: the shared builder, so `workflowTier` comes from the consultation's marker. */
  private subjectOf(consultation: ConsultationEntity, metadata: unknown = consultation.metadata): PersonalizationSubject {
    // Explicit fields: the entity exposes them as getters, which an object spread would drop.
    return personalizationSubjectOf({
      id: consultation.id,
      tenantId: consultation.tenantId,
      doctorId: consultation.doctorId,
      departmentId: consultation.departmentId,
      parentConsultationId: consultation.parentConsultationId,
      metadata,
    });
  }

  /**
   * The template the NOTE will use: the generation path's resolution when it is wired (it supplies
   * the governing workflow's tier and visit-branch slug), else the raw resolver without a workflow.
   */
  private async resolveAsGeneration(
    consultation: ConsultationEntity,
    metadata: unknown = consultation.metadata,
  ): Promise<ResolvedConsultationTemplate> {
    if (this.expectedNoteTemplates) {
      const viaGeneration = await this.expectedNoteTemplates.resolutionForConsultation({
        id: consultation.id,
        tenantId: consultation.tenantId,
        doctorId: consultation.doctorId,
        departmentId: consultation.departmentId,
        parentConsultationId: consultation.parentConsultationId,
        metadata,
      });
      if (viaGeneration) return viaGeneration.resolved;
    }
    return this.wired(this.resolution, 'Document template resolution').resolveForConsultation(this.subjectOf(consultation, metadata));
  }

  /** The consultation, or 404 for a miss AND for another tenant's row (404-over-403). */
  private async loadOwned(consultationId: string): Promise<ConsultationEntity> {
    const tenantId = this.requireTenantId();
    const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
    if (!consultation || consultation.tenantId !== tenantId) {
      throw new NotFoundException(`Consultation ${consultationId} not found`);
    }
    return consultation;
  }

  private requireTenantId(): string {
    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('Tenant ID is required');
    return tenantId;
  }

  private wired<T>(dependency: T | undefined, name: string): T {
    if (dependency === undefined) throw new ServiceUnavailableException(`${name} is not wired on this gateway`);
    return dependency;
  }
}
