import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { WorkflowDefinitionRepository } from '@arcaai/domains';
import { CORE_PALETTE_KEY } from '@arcaai/workflow-contract';

import { IDocumentTemplateService } from '../../document-template/IDocumentTemplateService';
import { personalizationSubjectOf, workflowTierOfAssignmentSource } from '../../document-template/resolution/personalization-subject';
import { IDocumentTemplateResolutionService, type ResolvedConsultationTemplate, type WorkflowTier } from '../../personalization/contracts';
import { IWorkflowAssignmentService } from '../../workflow-assignment/IWorkflowAssignmentService';
import { readRecordedVisitType } from '../consultation/open-markers';
import { readWorkflowSelectionMarker } from '../consultation/workflow-selection';
import { readGoverningEngineMarker } from '../governing-engine';
import { readWorkflowTier } from '../workflow-dispatch/workflow-tier-marker';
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
import { INHERIT_FACT_LEDGER, factLedgerOpinionOf, type FactLedgerOpinion } from '../fact-ledger/fact-ledger-opinion';
import { citationsOpinionOf, noteAgentRefOf, type NoteAgentRef } from './note-switches';
import type { AgentNoteSwitch } from '@arcaai/workflow-contract';

/** The Document template a consultation's note must follow. */
export interface ExpectedNoteTemplate {
  /** The template's slug (`arcaai-bren-soap-revisit`). */
  slug: string;
  /** TASK-1102 — null only for an explicit choice of the built-in shape (it has no row). */
  templateId: string | null;
  /** The visit-type catalogue key the branch was decided on (`new-visit` / `revisit`). */
  visitType: string;
  /**
   * The workflow whose visit branch named the template. TASK-1102: the governing workflow even when
   * a choice or a binding supplied the template; `''` when no workflow governs.
   */
  workflowDefinitionSlug: string;
  /** The template's sections, in the template's order, with their exact headings. */
  sections: TemplateSection[];
}

/** What the resolver reads off the consultation row. */
export interface ExpectedNoteTemplateSubject {
  id: string;
  tenantId: string;
  /** TASK-1102 — the doctor tier keys on it. Absent ⇒ no doctor rows apply. */
  doctorId?: string | null;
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
 *
 * ## TASK-1102 — the workflow's template is one tier of the resolver
 *
 * With `IDocumentTemplateResolutionService` wired, step 3's slug is handed to the ONE resolver as
 * the workflow tier (AC-2), so the explicit choice and the doctor / department / tenant bindings
 * apply here exactly as they do in the live lane, and only `choice | binding | workflow` is
 * enforced (AC-6). The workflow's tier is known when the assignment cascade chose it; a governing
 * or selected workflow reads the `workflowTier` marker stamped at open, and without one (W4 B4)
 * derives it as open does (`derivedWorkflowTier`).
 * With no rows and no choice the result is byte-identical to the derivation above (AC-3). Unwired
 * ⇒ the derivation above, unchanged.
 */
@Injectable()
export class ExpectedNoteTemplateService {
  private readonly logger = new Logger(ExpectedNoteTemplateService.name);

  constructor(
    @Inject(WorkflowDefinitionRepository) private readonly definitions: Pick<WorkflowDefinitionRepository, 'findPublishedBySlug'>,
    // `listWorkflowSets` is optional on the double: W4 B4 reads it to place a SELECTED workflow
    // (without a tier marker) in the department or tenant set, as open does.
    @Inject(IWorkflowAssignmentService)
    private readonly assignments: Pick<IWorkflowAssignmentService, 'resolve'> & Partial<Pick<IWorkflowAssignmentService, 'listWorkflowSets'>>,
    @Inject(IDocumentTemplateService) private readonly templates: Pick<IDocumentTemplateService, 'resolveForGeneration'>,
    // TASK-1102 — the ONE template resolver. Optional + trailing so every positional fixture keeps
    // its arity; ABSENT ⇒ the workflow-only derivation, exactly as before.
    @Optional()
    @Inject(IDocumentTemplateResolutionService)
    private readonly resolution?: Pick<IDocumentTemplateResolutionService, 'resolveForConsultation'>,
  ) {}

  async forConsultation(consultation: ExpectedNoteTemplateSubject): Promise<ExpectedNoteTemplate | null> {
    if (this.resolution) return expectedNoteTemplateOf(await this.resolutionForConsultation(consultation));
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
   * TASK-1102 — the consultation's template as the ONE resolver chooses it, with its provenance
   * (AC-4), whether or not it is enforced. `null` only when the resolver is not wired. The workflow
   * tier is the derivation {@link forConsultation} documents; a failed workflow lookup resolves
   * without a workflow template rather than without the rows. NEVER throws.
   */
  async resolutionForConsultation(consultation: ExpectedNoteTemplateSubject): Promise<ConsultationTemplateResolution | null> {
    if (!this.resolution) return null;
    try {
      let workflowDefinitionSlug: string | null = null;
      let laneSlug: string | null = null;
      let workflowTier: WorkflowTier | null = null;
      try {
        const governing = await this.governingWorkflow(consultation);
        if (governing) {
          workflowDefinitionSlug = governing.workflowDefinitionSlug;
          workflowTier = governing.workflowTier ?? (await this.derivedWorkflowTier(consultation, governing));
          const lane = governing.definition?.compiledConfig ? buildRealtimeLane(governing.definition.compiledConfig as never) : null;
          if (lane) {
            const handles =
              lane.conditions.length > 0
                ? resolveBranchHandles(lane, { trigger: { context: { visit_type: governing.visitType } }, vars: {}, nodes: {} })
                : [];
            laneSlug = realtimeDocumentTemplateSlug(lane, handles);
          }
        }
      } catch (error) {
        this.logger.warn({
          message: "The consultation's workflow could not be resolved — its template tier is skipped",
          consultationId: consultation.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const resolved = await this.resolution.resolveForConsultation(personalizationSubjectOf(consultation, { workflowTier }), { laneSlug });
      return { resolved, workflowDefinitionSlug };
    } catch (error) {
      this.logger.warn({
        message: 'Document template resolution failed — the note template is not enforced on this write',
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * W4 B4 — the tier of a governing / selected workflow when the consultation carries NO
   * `workflowTier` marker (opened before TASK-1102, or the stamp failed), derived the way open
   * derives it: a caller SELECTION is `explicit-department` / `explicit-tenant` by the set it is in
   * (`explicit-tenant` when no set exists); a cascade-chosen workflow takes the tier of the
   * assignment that names it now. A stamped marker wins (`null` here ⇒ the subject reads it).
   * Undecidable (rows moved, read failed) ⇒ `null` — the tenant placement, as before. Never throws.
   */
  private async derivedWorkflowTier(
    consultation: ExpectedNoteTemplateSubject,
    governing: { visitType: string; workflowDefinitionSlug: string },
  ): Promise<WorkflowTier | null> {
    if (readWorkflowTier(consultation.metadata)) return null;
    const departmentId = consultation.departmentId ?? null;
    try {
      const selected = readWorkflowSelectionMarker(consultation.metadata)?.workflowDefinitionSlug === governing.workflowDefinitionSlug;
      if (selected && typeof this.assignments.listWorkflowSets === 'function') {
        const sets = await this.assignments.listWorkflowSets(consultation.tenantId, CORE_PALETTE_KEY, departmentId);
        if (sets.department.some((member) => member.slug === governing.workflowDefinitionSlug)) return 'explicit-department';
        if (sets.tenant.some((member) => member.slug === governing.workflowDefinitionSlug)) return 'explicit-tenant';
        return sets.department.length === 0 && sets.tenant.length === 0 ? 'explicit-tenant' : null;
      }
      const assignment = await this.assignments.resolve(consultation.tenantId, CORE_PALETTE_KEY, departmentId, [`visit-type:${governing.visitType}`]);
      return assignment.workflowDefinitionSlug === governing.workflowDefinitionSlug ? workflowTierOfAssignmentSource(assignment.source) : null;
    } catch (error) {
      this.logger.warn({
        message: "The governing workflow's tier could not be derived — its template sits at the tenant tier",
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

  /**
   * TASK-1177 — the fact-ledger opinion (`graph.settings.factLedger`) of the consultation's governing
   * workflow, the SAME workflow the template and the add-ons come from. No workflow or an unpublished
   * slug ⇒ `inherit` (the settings cascade decides). Throws on a failed lookup: the policy service
   * decides what a failure means.
   */
  async factLedgerForConsultation(
    consultation: ExpectedNoteTemplateSubject,
  ): Promise<{ opinion: FactLedgerOpinion; workflowDefinitionSlug: string | null; noteAgent: NoteAgentRef | null }> {
    const governing = await this.governingWorkflow(consultation);
    if (!governing?.definition) return { opinion: { ...INHERIT_FACT_LEDGER }, workflowDefinitionSlug: null, noteAgent: null };
    return {
      opinion: factLedgerOpinionOf(governing.definition),
      workflowDefinitionSlug: governing.workflowDefinitionSlug,
      // TASK-1183 — the agent that writes this consultation's note (OD-2), for its own switches.
      noteAgent: noteAgentRefOf(governing.definition),
    };
  }

  /**
   * TASK-1183 — the inline-citations opinion (`graph.settings.citations.mode`) of the governing
   * workflow and its note-writing agent. No workflow ⇒ `inherit` and no agent. Throws on a failed
   * lookup: the citation policy decides what a failure means.
   */
  async citationsForConsultation(
    consultation: ExpectedNoteTemplateSubject,
  ): Promise<{ mode: AgentNoteSwitch; workflowDefinitionSlug: string | null; noteAgent: NoteAgentRef | null }> {
    const governing = await this.governingWorkflow(consultation);
    if (!governing?.definition) return { mode: 'inherit', workflowDefinitionSlug: null, noteAgent: null };
    return {
      mode: citationsOpinionOf(governing.definition),
      workflowDefinitionSlug: governing.workflowDefinitionSlug,
      noteAgent: noteAgentRefOf(governing.definition),
    };
  }

  /** The consultation's visit type and governing workflow (its published version, or `null`). Throws on a failed lookup. */
  private async governingWorkflow(consultation: ExpectedNoteTemplateSubject): Promise<{
    visitType: string;
    workflowDefinitionSlug: string;
    /** TASK-1102 — where the workflow came from; `null` for a governing / selected workflow (not recorded). */
    workflowTier: WorkflowTier | null;
    definition: Awaited<ReturnType<WorkflowDefinitionRepository['findPublishedBySlug']>>;
  } | null> {
    const visitType = DEFAULT_VISIT_TYPE_SERVICE.forConsultation(consultation.tenantId, {
      isFollowUp: Boolean(consultation.parentConsultationId),
      recorded: readRecordedVisitType(consultation.metadata),
    }).key;

    let workflowTier: WorkflowTier | null = null;
    let workflowDefinitionSlug =
      readGoverningEngineMarker(consultation.metadata)?.workflowDefinitionSlug ||
      readWorkflowSelectionMarker(consultation.metadata)?.workflowDefinitionSlug ||
      null;
    if (!workflowDefinitionSlug) {
      const assignment = await this.assignments.resolve(consultation.tenantId, CORE_PALETTE_KEY, consultation.departmentId ?? null, [
        `visit-type:${visitType}`,
      ]);
      workflowDefinitionSlug = assignment.workflowDefinitionSlug;
      workflowTier = workflowTierOfAssignmentSource(assignment.source);
    }
    if (!workflowDefinitionSlug) return null;

    const definition = await this.definitions.findPublishedBySlug(consultation.tenantId, workflowDefinitionSlug);
    return { visitType, workflowDefinitionSlug, workflowTier, definition };
  }
}

/** TASK-1102 — the resolver's answer for one consultation, and the workflow that governs it. */
export interface ConsultationTemplateResolution {
  resolved: ResolvedConsultationTemplate;
  /** The governing workflow's slug, or `null` when none governs. */
  workflowDefinitionSlug: string | null;
}

/**
 * TASK-1102 AC-6 — the template a note must follow, from a resolution: only an ENFORCED one
 * (`choice | binding | workflow`) with at least one section. Field-for-field what the workflow-only
 * derivation returns, so a zero-row consultation is byte-identical (AC-3).
 */
export function expectedNoteTemplateOf(resolution: ConsultationTemplateResolution | null): ExpectedNoteTemplate | null {
  if (!resolution?.resolved.enforced) return null;
  const { resolved } = resolution;
  const sections = (resolved.compiled?.checklist ?? [])
    .filter((entry) => entry.key && entry.title)
    .map((entry) => ({ key: entry.key, title: entry.title }));
  if (sections.length === 0) return null;
  return {
    slug: resolved.slug,
    templateId: resolved.templateId,
    visitType: resolved.visitTypeKey,
    workflowDefinitionSlug: resolution.workflowDefinitionSlug ?? '',
    sections,
  };
}

/** What a write path stores, and why. */
export interface ConsultationNoteConformance {
  content: string;
  gaps: TemplateConformanceGap[];
  /** `null` when no template applies (nothing was enforced). */
  expected: ExpectedNoteTemplate | null;
  /**
   * TASK-1102 AC-4 — the resolver's answer the conformance was decided on, enforced or not, for the
   * `SummaryMeta` stamps. `null` when the resolver is unwired (or the double has no resolution read).
   */
  resolution: ResolvedConsultationTemplate | null;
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
  if (!resolver || !consultation || !content.trim()) {
    return { content, gaps: [], expected: null, resolution: null, conformance: null, recordedFacts: true };
  }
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
  // TASK-1102 — ONE resolution per write: the provenance stamped on the note and the template it is
  // conformed to come from the same answer. A resolver without the read (an older host / a test
  // double), or one not wired to the TASK-1102 resolver, takes the `forConsultation` path as before.
  const resolution =
    // swallow-ok: `resolutionForConsultation` never throws (it logs and answers null).
    typeof resolver.resolutionForConsultation === 'function' ? await resolver.resolutionForConsultation(consultation).catch(() => null) : null;
  // A resolver that throws is treated like one that answers null — the note is stored as written.
  // swallow-ok: `forConsultation` never throws (it logs and answers null); never lose a note to a lookup.
  const expected = resolution ? expectedNoteTemplateOf(resolution) : await resolver.forConsultation(consultation).catch(() => null);
  const resolved = resolution?.resolved ?? null;
  if (!expected) return { content: withAddons(content), gaps: [], expected: null, resolution: resolved, conformance: null, recordedFacts };
  const conformance = conformNoteToTemplate(content, expected.sections);
  return {
    content: withAddons(conformance.content),
    gaps: templateConformanceGaps(conformance, { templateSlug: expected.slug, visitType: expected.visitType }),
    expected,
    resolution: resolved,
    conformance,
    recordedFacts,
  };
}

/** What a note write path needs of {@link ExpectedNoteTemplateService}; the add-on read is optional (older hosts / test doubles). */
export type NoteTemplateResolver = Pick<ExpectedNoteTemplateService, 'forConsultation'> &
  Partial<Pick<ExpectedNoteTemplateService, 'noteAddonsForConsultation' | 'resolutionForConsultation'>>;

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
