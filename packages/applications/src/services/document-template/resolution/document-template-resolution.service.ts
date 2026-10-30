import { Inject, Injectable, Logger } from '@nestjs/common';
import { DocumentTemplateAssignmentEntity, DocumentTemplateAssignmentRepository, PipelinePolicyScope } from '@arcaai/domains';

import {
  IDocumentTemplateResolutionService,
  readDocumentTemplateOverride,
  walkTiers,
  type PersonalizationSubject,
  type ResolvedConsultationTemplate,
  type TierResolvedVia,
  type TierStep,
  type WorkflowTier,
} from '../../personalization/contracts';
import { IDocumentTemplateService, type ResolvedDocumentTemplate } from '../IDocumentTemplateService';
import { compileDocumentTemplate } from '../document-template-compiler';
import { SOAP_NOTE_SHAPE, SOAP_NOTE_SLUG } from '../platform-document-shapes';

/**
 * The built-in SOAP shape — the floor of the chain (AC-2 step 9). Byte-identical to the
 * `PLATFORM_FALLBACK` that `DocumentTemplateService.resolveForGeneration` serves: same frozen
 * shape, same pure compiler.
 */
export const BUILTIN_DOCUMENT_TEMPLATE: ResolvedDocumentTemplate = Object.freeze({
  templateId: null,
  slug: SOAP_NOTE_SLUG,
  versionNumber: null,
  documentTemplateVersionId: null,
  compiled: compileDocumentTemplate(SOAP_NOTE_SHAPE),
});

/** AC-6: conformance is enforced only for these. `tenant-default` and `builtin` stay unenforced, as before. */
const ENFORCED_VIA: ReadonlySet<TierResolvedVia> = new Set<TierResolvedVia>(['choice', 'binding', 'workflow']);

/** A workflow picked from, or defaulted by, the DEPARTMENT set puts its template at the department tier. */
const DEPARTMENT_WORKFLOW_TIERS: ReadonlySet<WorkflowTier> = new Set<WorkflowTier>(['department', 'explicit-department']);

type Candidate = ResolvedDocumentTemplate;

/**
 * TASK-1102 (L-RES) — the ONE document-template resolver (AC-2, AC-5).
 *
 * | # | Step | `resolvedFrom` / `resolvedVia` |
 * |---|---|---|
 * | 1 | the sticky explicit choice (`documentTemplateOverride` marker), re-verified servable | `explicit` / `choice` |
 * | 2 | DOCTOR row for the consultation's department (exact, then `''`) | `doctor` / `binding` |
 * | 3 | DOCTOR general row (exact, then `''`) | `doctor` / `binding` |
 * | 4 | DEPARTMENT row (exact, then `''`) | `department` / `binding` |
 * | 5 | the workflow's visit-branch template, when the workflow came from the DEPARTMENT tier | `department` / `workflow` |
 * | 6 | TENANT row (exact, then `''`) | `tenant` / `binding` |
 * | 7 | the workflow's visit-branch template, when the workflow came from the tenant / platform tier (or the tier is unknown) | `tenant` / `workflow` |
 * | 8 | the tenant `isDefault` template | `tenant` / `tenant-default` |
 * | 9 | the built-in SOAP shape | `default` / `builtin` |
 *
 * The workflow's template is supplied by the caller as `laneSlug`: the live lane has its frozen
 * lane, `ExpectedNoteTemplateService` derives it from the governing workflow. `null`/absent means
 * no workflow names one, so steps 5 and 7 contribute nothing.
 *
 * Rot. A matched row (or choice) whose template is no longer servable is skipped with a warn and
 * the walk continues. A workflow template that rotted ALSO suppresses step 8: the workflow's bind
 * was explicit, and `resolveForGeneration` has always answered a bound-but-unservable slug with
 * the built-in shape rather than quietly serving the tenant default — so with no assignment rows a
 * consultation resolves exactly as it did before this ticket (AC-3).
 *
 * Servability is never re-implemented here: every candidate goes through
 * `IDocumentTemplateService.resolveForGeneration`, whose signature this ticket does not change.
 *
 * NEVER throws. Logs ids, slugs and step labels only.
 */
@Injectable()
export class DocumentTemplateResolutionService extends IDocumentTemplateResolutionService {
  private readonly logger = new Logger(DocumentTemplateResolutionService.name);

  constructor(
    @Inject(DocumentTemplateAssignmentRepository)
    private readonly assignments: Pick<DocumentTemplateAssignmentRepository, 'findCandidates'>,
    @Inject(IDocumentTemplateService) private readonly templates: Pick<IDocumentTemplateService, 'resolveForGeneration'>,
  ) {
    super();
  }

  async resolveForConsultation(subject: PersonalizationSubject, options: { laneSlug?: string | null } = {}): Promise<ResolvedConsultationTemplate> {
    const overrideSlug = readDocumentTemplateOverride(subject?.metadata)?.slug ?? null;
    const visitTypeKey = typeof subject?.visitTypeKey === 'string' ? subject.visitTypeKey : '';
    try {
      const walk = await walkTiers<Candidate>(
        this.steps(subject, visitTypeKey, overrideSlug, options.laneSlug ?? null),
        {
          tier: 'default',
          via: 'builtin',
          value: BUILTIN_DOCUMENT_TEMPLATE,
        },
        {
          onSkip: (skip) =>
            this.logger.warn({
              message: 'A document-template candidate was skipped — the next tier answers',
              consultationId: subject.consultationId,
              tenantId: subject.tenantId,
              step: skip.label,
              reason: skip.reason,
            }),
        },
      );
      // The doctor's department binding and the department row both matched on THIS department.
      const matchedDepartmentId =
        walk.label?.startsWith('doctor/department/') || walk.label?.startsWith('department/') ? (subject.departmentId ?? null) : null;
      return toResult(walk.value, walk.tier, walk.via, walk.matchedKey, visitTypeKey, overrideSlug, matchedDepartmentId);
    } catch (error) {
      this.logger.error({
        message: 'Document template resolution failed — serving the built-in shape',
        consultationId: subject?.consultationId ?? null,
        tenantId: subject?.tenantId ?? null,
        error: error instanceof Error ? error.message : String(error),
      });
      return toResult(BUILTIN_DOCUMENT_TEMPLATE, 'default', 'builtin', null, visitTypeKey, overrideSlug, null);
    }
  }

  private steps(subject: PersonalizationSubject, visitTypeKey: string, overrideSlug: string | null, laneSlug: string | null): TierStep<Candidate>[] {
    const { tenantId, doctorId, departmentId } = subject;
    const keys = visitTypeKey ? [visitTypeKey, ''] : [''];
    const keyLabel = (key: string) => (key === '' ? 'any' : key);

    let candidates: Promise<DocumentTemplateAssignmentEntity[]> | undefined;
    const rows = (): Promise<DocumentTemplateAssignmentEntity[]> =>
      (candidates ??= this.assignments.findCandidates(tenantId, { doctorId: doctorId ?? null, departmentId: departmentId ?? null }).catch((error) => {
        this.logger.warn({
          message: 'Document template assignments could not be read — resolving without them',
          consultationId: subject.consultationId,
          tenantId,
          error: error instanceof Error ? error.message : String(error),
        });
        return [];
      }));

    // A template named on purpose (a row, the choice, the workflow) is served only when it still
    // resolves to ITSELF; `resolveForGeneration` answers anything else with the built-in shape.
    const named = (slug: string) => () => this.templates.resolveForGeneration(tenantId, slug);
    const isServable = (slug: string) => (value: Candidate) => value.templateId !== null && value.slug === slug;

    const rowStep = (
      tier: 'doctor' | 'department' | 'tenant',
      label: string,
      key: string,
      match: (row: DocumentTemplateAssignmentEntity) => boolean,
    ): TierStep<Candidate> => {
      let slug: string | null = null;
      return {
        tier,
        via: 'binding',
        matchedKey: key,
        label: `${label}/${keyLabel(key)}`,
        load: async () => {
          const found = (await rows()).find((row) => row.visitTypeKey === key && match(row));
          slug = found?.documentTemplateSlug ?? null;
          return slug ? this.templates.resolveForGeneration(tenantId, slug) : null;
        },
        accept: (value) => slug !== null && isServable(slug)(value),
      };
    };

    const steps: TierStep<Candidate>[] = [];

    if (overrideSlug) {
      steps.push({
        tier: 'explicit',
        via: 'choice',
        matchedKey: null,
        label: 'explicit',
        load: named(overrideSlug),
        // The built-in default is selectable (OD-5) though no tenant row carries it.
        accept: (value) => isServable(overrideSlug)(value) || (overrideSlug === SOAP_NOTE_SLUG && value.slug === SOAP_NOTE_SLUG),
      });
    }

    if (doctorId) {
      const ownRow = (row: DocumentTemplateAssignmentEntity) => row.scope === PipelinePolicyScope.DOCTOR && row.scopeId === doctorId;
      if (departmentId) {
        for (const key of keys) steps.push(rowStep('doctor', 'doctor/department', key, (row) => ownRow(row) && row.departmentId === departmentId));
      }
      for (const key of keys) steps.push(rowStep('doctor', 'doctor/general', key, (row) => ownRow(row) && !row.departmentId));
    }

    if (departmentId) {
      for (const key of keys) {
        steps.push(rowStep('department', 'department', key, (row) => row.scope === PipelinePolicyScope.DEPARTMENT && row.scopeId === departmentId));
      }
    }

    // A rotted workflow bind suppresses the tenant default (see the class doc).
    let workflowRotted = false;
    const workflowStep = (tier: 'department' | 'tenant'): TierStep<Candidate> => ({
      tier,
      via: 'workflow',
      matchedKey: null,
      label: `workflow/${tier}`,
      load: () => (laneSlug ? named(laneSlug)() : null),
      accept: (value) => {
        const ok = laneSlug !== null && isServable(laneSlug)(value);
        if (!ok) workflowRotted = true;
        return ok;
      },
    });
    const workflowAtDepartmentTier = subject.workflowTier !== null && DEPARTMENT_WORKFLOW_TIERS.has(subject.workflowTier);

    if (workflowAtDepartmentTier) steps.push(workflowStep('department'));
    for (const key of keys) steps.push(rowStep('tenant', 'tenant', key, (row) => row.scope === PipelinePolicyScope.TENANT));
    if (!workflowAtDepartmentTier) steps.push(workflowStep('tenant'));

    steps.push({
      tier: 'tenant',
      via: 'tenant-default',
      matchedKey: null,
      label: 'tenant-default',
      // No default configured ⇒ `resolveForGeneration` answers the built-in shape: that is
      // "nothing at this step", not a rotted candidate, so it is not a skip.
      load: async () => {
        if (workflowRotted) return null;
        const value = await this.templates.resolveForGeneration(tenantId);
        return value.templateId !== null ? value : null;
      },
    });

    return steps;
  }
}

function toResult(
  value: Candidate,
  resolvedFrom: ResolvedConsultationTemplate['resolvedFrom'],
  resolvedVia: TierResolvedVia,
  matchedVisitTypeKey: string | null,
  visitTypeKey: string,
  overrideSlug: string | null,
  matchedDepartmentId: string | null,
): ResolvedConsultationTemplate {
  return {
    templateId: value.templateId,
    slug: value.slug,
    versionNumber: value.versionNumber,
    documentTemplateVersionId: value.documentTemplateVersionId,
    compiled: value.compiled,
    resolvedFrom,
    resolvedVia,
    matchedVisitTypeKey,
    matchedDepartmentId,
    visitTypeKey,
    name: value.compiled?.title ?? null,
    overrideSlug,
    enforced: ENFORCED_VIA.has(resolvedVia),
  };
}
