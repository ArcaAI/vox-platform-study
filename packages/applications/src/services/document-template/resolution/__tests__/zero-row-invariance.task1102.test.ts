/**
 * TASK-1102 AC-3 (L-RES) — zero-row invariance.
 *
 * With NO assignment rows and NO explicit choice, every caller of the new resolver resolves
 * byte-identically to what it resolved before TASK-1102:
 *
 * | Caller | Before | After |
 * |---|---|---|
 * | `ExpectedNoteTemplateService.forConsultation` (composer + conformance) | the workflow's visit-branch template, else `null` | the same, through the resolver |
 * | the live lane (`ensureTemplateResolved`) | `resolveForGeneration(tenant, laneSlug)` | `resolveForConsultation(subject, { laneSlug })` |
 * | edit-capture (`resolveDiffTemplate`) | `resolveForGeneration(tenant)` | `ExpectedNoteTemplateService.resolutionForConsultation(subject)` — the generation-path template, i.e. the live lane's `resolveForGeneration(tenant, laneSlug)` (W4 B6, deliberate) |
 *
 * The edit-capture row is the one DELIBERATE change (W4 B6): the diff now keys on the template the
 * note was generated against, so with no rows it follows the workflow's visit-branch template rather
 * than the tenant default (which re-keyed a department workflow's note, OD-1 S2).
 *
 * The table crosses every catalog state the W0 Q5 fixtures exercise: the workflow's template
 * servable / DRAFT / unpinned / missing, a tenant default present / absent, no workflow at all,
 * both visit types, with and without a department, every workflow-source tier.
 */
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentTemplateStatus } from '@arcaai/domains';

import { ExpectedNoteTemplateService } from '../../../consultation/note-composition/expected-note-template.service';
import type { ResolvedDocumentTemplate } from '../../IDocumentTemplateService';
import { DocumentTemplateResolutionService } from '../document-template-resolution.service';
import { personalizationSubjectOf } from '../personalization-subject';
import { assignmentsOf, catalogService, TENANT, type CatalogTemplate } from './fixtures/template-catalog';
import { visitBranchWorkflow } from './fixtures/visit-branch-workflow';

const WORKFLOW = 'arcaai-bren-consultation';
const NEW_VISIT = 'arcaai-bren-soap-new-visit';
const REVISIT = 'arcaai-bren-soap-revisit';

type WorkflowTemplateState = 'servable' | 'draft' | 'unpinned' | 'missing';

function catalog(state: WorkflowTemplateState, tenantDefault: boolean): CatalogTemplate[] {
  const templates: CatalogTemplate[] = [];
  if (state !== 'missing') {
    for (const slug of [NEW_VISIT, REVISIT]) {
      templates.push({
        slug,
        status: state === 'draft' ? DocumentTemplateStatus.DRAFT : DocumentTemplateStatus.PUBLISHED,
        pinnedVersionNumber: state === 'unpinned' ? null : 1,
      });
    }
  }
  if (tenantDefault) templates.push({ slug: 'clinic-default', isDefault: true });
  return templates;
}

const STATES: WorkflowTemplateState[] = ['servable', 'draft', 'unpinned', 'missing'];
const CASES = STATES.flatMap((state) =>
  [true, false].flatMap((tenantDefault) =>
    [null, 'revisit'].flatMap((visitType) =>
      [WORKFLOW, null].flatMap((assignmentSlug) =>
        (['department', 'tenant', 'platform-default'] as const).flatMap((source) =>
          ['dept-bren', null].map((departmentId) => ({ state, tenantDefault, visitType, assignmentSlug, source, departmentId })),
        ),
      ),
    ),
  ),
);

function fixture(c: (typeof CASES)[number]) {
  const { service: templates } = catalogService(catalog(c.state, c.tenantDefault));
  const definitions = {
    findPublishedBySlug: vi.fn(async (_t: string, slug: string) =>
      slug === WORKFLOW ? { compiledConfig: visitBranchWorkflow(WORKFLOW, TENANT, { newVisit: NEW_VISIT, revisit: REVISIT }) } : null,
    ),
  };
  const assignments = { resolve: vi.fn(async () => ({ workflowDefinitionSlug: c.assignmentSlug, source: c.source, selector: [] })) };
  const resolver = new DocumentTemplateResolutionService(assignmentsOf([]) as never, templates);
  const consultation = {
    id: 'c-ac3',
    tenantId: TENANT,
    doctorId: 'doctor-ac3',
    departmentId: c.departmentId,
    parentConsultationId: null,
    metadata: c.visitType ? { visitType: c.visitType } : null,
  };
  return {
    templates,
    resolver,
    consultation,
    legacy: new ExpectedNoteTemplateService(definitions as never, assignments as never, templates),
    wired: new ExpectedNoteTemplateService(definitions as never, assignments as never, templates, resolver),
  };
}

const shapeOf = (r: ResolvedDocumentTemplate) => ({
  templateId: r.templateId,
  slug: r.slug,
  versionNumber: r.versionNumber,
  documentTemplateVersionId: r.documentTemplateVersionId,
  compiled: r.compiled,
});

const label = (c: (typeof CASES)[number]) =>
  `template ${c.state}, default ${c.tenantDefault}, visit ${c.visitType ?? 'derived'}, workflow ${c.assignmentSlug ?? 'none'} (${c.source}), dept ${c.departmentId ?? 'none'}`;

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('TASK-1102 AC-3 — zero rows, no choice: every caller resolves exactly as before', () => {
  it(`covers ${CASES.length} catalog / workflow / visit-type / department combinations`, () => {
    expect(CASES.length).toBe(192);
  });

  it.each(CASES.map((c) => [label(c), c] as const))('ExpectedNoteTemplateService — %s', async (_label, c) => {
    const { legacy, wired, consultation, resolver } = fixture(c);
    const resolve = vi.spyOn(resolver, 'resolveForConsultation');
    expect(await wired.forConsultation(consultation)).toEqual(await legacy.forConsultation(consultation));
    // ...and the wired service really did go through the resolver.
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it.each(CASES.map((c) => [label(c), c] as const))('live lane — %s', async (_label, c) => {
    const { templates, resolver, consultation } = fixture(c);
    // The live lane's frozen slug is the workflow branch's template, or null without a workflow.
    const laneSlug = c.assignmentSlug ? (c.visitType === 'revisit' ? REVISIT : NEW_VISIT) : null;
    const before = await templates.resolveForGeneration(TENANT, laneSlug ?? undefined);
    const after = await resolver.resolveForConsultation(personalizationSubjectOf(consultation), { laneSlug });
    expect(shapeOf(after)).toEqual(shapeOf(before));
  });

  it.each(CASES.map((c) => [label(c), c] as const))('edit-capture diff keys on the generation-path template (W4 B6) — %s', async (_label, c) => {
    const { templates, wired, consultation } = fixture(c);
    const laneSlug = c.assignmentSlug ? (c.visitType === 'revisit' ? REVISIT : NEW_VISIT) : null;
    const generation = await templates.resolveForGeneration(TENANT, laneSlug ?? undefined);
    const diff = await wired.resolutionForConsultation(consultation);
    expect(diff?.resolved.compiled).toEqual(generation.compiled);
  });
});
