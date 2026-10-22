import { Inject, Injectable, Logger } from '@nestjs/common';
import { WorkflowDefinitionRepository } from '@arcaai/domains';
import { CORE_PALETTE_KEY } from '@arcaai/workflow-contract';

import { IDocumentTemplateService } from '../../document-template/IDocumentTemplateService';
import { IWorkflowAssignmentService } from '../../workflow-assignment/IWorkflowAssignmentService';
import { readRecordedVisitType } from '../consultation/open-markers';
import { readWorkflowSelectionMarker } from '../consultation/workflow-selection';
import { readGoverningEngineMarker } from '../governing-engine';
import { buildRealtimeLane, realtimeDocumentTemplateSlug } from '../live-documentation/realtime/realtime-lane';
import { resolveBranchHandles } from '../live-documentation/realtime/realtime-executor';
import {
  conformNoteToTemplate,
  templateConformanceGaps,
  type NoteTemplateConformance,
  type TemplateConformanceGap,
  type TemplateSection,
} from '../summary/note-template-conformance';
import { DEFAULT_VISIT_TYPE_SERVICE } from '../visit-type/visit-type.service';
import { withRecordedFacts } from '../harness/recorded-facts';
import { DEFAULT_NOTE_ADDONS, noteAddonsOf, type NoteAddons } from './note-addons';

/** The Document template a consultation's note must follow. */
export interface ExpectedNoteTemplate {
  /** The template's slug (`arcaai-bren-soap-revisit`). */
  slug: string;
  templateId: string;
  /** The visit-type catalogue key the branch was decided on (`new-visit` / `revisit`). */
  visitType: string;
  /** The workflow whose visit branch named the template. */
  workflowDefinitionSlug: string;
  /** The template's sections, in the template's order, with their exact headings. */
  sections: TemplateSection[];
}

/** What the resolver reads off the consultation row. */
export interface ExpectedNoteTemplateSubject {
  id: string;
  tenantId: string;
  departmentId?: string | null;
  parentConsultationId?: string | null;
  metadata?: unknown;
}

/**
 * TASK-1092 lane DT — the Document template a consultation's note MUST follow, derived from the
 * consultation itself: its department and its visit type.
 *
 * The derivation is the live lane's own, made independently of the live session (whose frozen
 * choice is exactly what this checks):
 *
 *  1. the visit type — `DEFAULT_VISIT_TYPE_SERVICE.forConsultation` over the recorded value and the
 *     parent link, as `ensureSubstrateResolved` and the handoff derive it;
 *  2. the workflow — the consultation's governing run, else its recorded selection, else the
 *     DEPARTMENT's assignment with the visit-type selector, as the dispatcher selects it (the live
 *     lane's cascade drops the department; this one does not);
 *  3. the template — the slug on the summary node the workflow's visit branch reaches
 *     (`realtimeDocumentTemplateSlug` over `resolveBranchHandles`), resolved to its pinned version.
 *
 * `null` when there is nothing to enforce: no workflow, no node naming a template, or a slug that
 * does not resolve to a published template. NEVER throws.
 */
@Injectable()
export class ExpectedNoteTemplateService {
  private readonly logger = new Logger(ExpectedNoteTemplateService.name);

  constructor(
    @Inject(WorkflowDefinitionRepository) private readonly definitions: Pick<WorkflowDefinitionRepository, 'findPublishedBySlug'>,
    @Inject(IWorkflowAssignmentService) private readonly assignments: Pick<IWorkflowAssignmentService, 'resolve'>,
    @Inject(IDocumentTemplateService) private readonly templates: Pick<IDocumentTemplateService, 'resolveForGeneration'>,
  ) {}

  async forConsultation(consultation: ExpectedNoteTemplateSubject): Promise<ExpectedNoteTemplate | null> {
    try {
      const governing = await this.governingWorkflow(consultation);
      if (!governing) return null;
      const { visitType, workflowDefinitionSlug, definition } = governing;
      const lane = definition?.compiledConfig ? buildRealtimeLane(definition.compiledConfig as never) : null;
      if (!lane) return null;
      const handles =
        lane.conditions.length > 0 ? resolveBranchHandles(lane, { trigger: { context: { visit_type: visitType } }, vars: {}, nodes: {} }) : [];
      const slug = realtimeDocumentTemplateSlug(lane, handles);
      if (!slug) return null;

      const resolved = await this.templates.resolveForGeneration(consultation.tenantId, slug);
      // The platform fallback answers for a slug that is not published: that is not this template.
      if (!resolved.templateId || resolved.slug !== slug) {
        this.logger.warn({
          message: 'The workflow names a document template that does not resolve — the note template cannot be enforced',
          consultationId: consultation.id,
          workflowDefinitionSlug,
          documentTemplateSlug: slug,
        });
        return null;
      }
      const sections = (resolved.compiled?.checklist ?? [])
        .filter((entry) => entry.key && entry.title)
        .map((entry) => ({ key: entry.key, title: entry.title }));
      if (sections.length === 0) return null;
      return { slug, templateId: resolved.templateId, visitType, workflowDefinitionSlug, sections };
    } catch (error) {
      this.logger.warn({
        message: 'Expected note template could not be resolved — the note template is not enforced on this write',
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * TASK-1092 w6d — the case-note add-ons (`graph.settings.noteAddons`) of the consultation's
   * governing workflow — the SAME workflow {@link forConsultation} derives the template from, read
   * off its published version. No workflow, an unpublished slug, or a failed lookup ⇒ every add-on
   * on (the note as it was before add-ons were switchable). NEVER throws.
   */
  async noteAddonsForConsultation(consultation: ExpectedNoteTemplateSubject): Promise<NoteAddons> {
    try {
      const governing = await this.governingWorkflow(consultation);
      return governing ? noteAddonsOf(governing.definition) : { ...DEFAULT_NOTE_ADDONS };
    } catch (error) {
      this.logger.warn({
        message: 'Note add-ons could not be resolved — every add-on stays on for this write',
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return { ...DEFAULT_NOTE_ADDONS };
    }
  }

  /** The consultation's visit type and governing workflow (its published version, or `null`). Throws on a failed lookup. */
  private async governingWorkflow(consultation: ExpectedNoteTemplateSubject): Promise<{
    visitType: string;
    workflowDefinitionSlug: string;
    definition: Awaited<ReturnType<WorkflowDefinitionRepository['findPublishedBySlug']>>;
  } | null> {
    const visitType = DEFAULT_VISIT_TYPE_SERVICE.forConsultation(consultation.tenantId, {
      isFollowUp: Boolean(consultation.parentConsultationId),
      recorded: readRecordedVisitType(consultation.metadata),
    }).key;

    const workflowDefinitionSlug =
      readGoverningEngineMarker(consultation.metadata)?.workflowDefinitionSlug ||
      readWorkflowSelectionMarker(consultation.metadata)?.workflowDefinitionSlug ||
      (await this.assignments.resolve(consultation.tenantId, CORE_PALETTE_KEY, consultation.departmentId ?? null, [`visit-type:${visitType}`]))
        .workflowDefinitionSlug;
    if (!workflowDefinitionSlug) return null;

    const definition = await this.definitions.findPublishedBySlug(consultation.tenantId, workflowDefinitionSlug);
    return { visitType, workflowDefinitionSlug, definition };
  }
}

/** What a write path stores, and why. */
export interface ConsultationNoteConformance {
  content: string;
  gaps: TemplateConformanceGap[];
  /** `null` when no template applies (nothing was enforced). */
  expected: ExpectedNoteTemplate | null;
  conformance: NoteTemplateConformance | null;
  /**
   * TASK-1092 w6d — the workflow's "Today's Recorded Facts" add-on. `false` ⇒ `content` carries no
   * recorded-facts block, and the harness delivery appends none.
   */
  recordedFacts: boolean;
}

/**
 * TASK-1092 lane DT — `content` conformed to the consultation's Document template, with the review
 * gaps the conformance raised. The one call every note write path makes (harness delivery,
 * correction splice, clinician save). No template, an empty note, or an unwired resolver ⇒ the
 * content unchanged and no gap. Never throws.
 */
export async function conformNoteForConsultation(
  resolver: NoteTemplateResolver | undefined,
  consultation: ExpectedNoteTemplateSubject | null | undefined,
  content: string,
): Promise<ConsultationNoteConformance> {
  if (!resolver || !consultation || !content.trim()) return { content, gaps: [], expected: null, conformance: null, recordedFacts: true };
  // TASK-1092 w6d — the workflow's add-ons. A resolver without the method (an older host) or one
  // that throws keeps every add-on on: the note as it was before add-ons were switchable.
  // swallow-ok: `noteAddonsForConsultation` never throws (it logs and answers the defaults).
  const addons =
    typeof resolver.noteAddonsForConsultation === 'function'
      ? await resolver.noteAddonsForConsultation(consultation).catch(() => DEFAULT_NOTE_ADDONS)
      : DEFAULT_NOTE_ADDONS;
  const recordedFacts = addons.recordedFacts;
  // Add-on off: a recorded-facts block already in the note (a version written while it was on, or a
  // copy the model wrote) is not kept. Nothing else changes; a note without one is returned as is.
  const withAddons = (note: string): string => (recordedFacts ? note : withRecordedFacts(note, null));
  // A resolver that throws is treated like one that answers null — the note is stored as written.
  // swallow-ok: `forConsultation` never throws (it logs and answers null); never lose a note to a lookup.
  const expected = await resolver.forConsultation(consultation).catch(() => null);
  if (!expected) return { content: withAddons(content), gaps: [], expected: null, conformance: null, recordedFacts };
  const conformance = conformNoteToTemplate(content, expected.sections);
  return {
    content: withAddons(conformance.content),
    gaps: templateConformanceGaps(conformance, { templateSlug: expected.slug, visitType: expected.visitType }),
    expected,
    conformance,
    recordedFacts,
  };
}

/** What a note write path needs of {@link ExpectedNoteTemplateService}; the add-on read is optional (older hosts / test doubles). */
export type NoteTemplateResolver = Pick<ExpectedNoteTemplateService, 'forConsultation'> &
  Partial<Pick<ExpectedNoteTemplateService, 'noteAddonsForConsultation'>>;

/** PHI-free log fields of a conformance: counts, flags, and HEADINGS (template / model titles, never body text). */
export function conformanceLogFields(result: ConsultationNoteConformance): Record<string, unknown> {
  const c = result.conformance;
  return {
    documentTemplateSlug: result.expected?.slug ?? null,
    visitType: result.expected?.visitType ?? null,
    workflowDefinitionSlug: result.expected?.workflowDefinitionSlug ?? null,
    changed: c?.changed ?? false,
    templateMismatch: c?.templateMismatch ?? false,
    foreignHeadings: c?.foreignHeadings ?? [],
    renamed: c?.renamed.length ?? 0,
    moved: c?.moved.map((move) => ({ toKey: move.toKey, how: move.how })) ?? [],
    added: c?.added ?? [],
    reordered: c?.reordered ?? false,
    demoted: c?.demoted.length ?? 0,
    trailers: c?.trailers ?? [],
    gaps: result.gaps.length,
  };
}
