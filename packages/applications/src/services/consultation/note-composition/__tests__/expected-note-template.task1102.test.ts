/**
 * TASK-1102 T3 (L-RES) — `ExpectedNoteTemplateService` goes through the ONE resolver (AC-5), so
 * the composer and conformance follow the explicit choice and the assignment rows, and enforce
 * only `choice | binding | workflow` (AC-6).
 *
 * The catalog is a real `DocumentTemplateService`; the workflow is the seeded BREN visit split.
 */
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PipelinePolicyScope } from '@arcaai/domains';

import { conformNoteForConsultation, ExpectedNoteTemplateService } from '../expected-note-template.service';
import { TENANT_WORKFLOW_GOVERNS_MARKER } from '../../governing-engine';
import { DocumentTemplateResolutionService } from '../../../document-template/resolution/document-template-resolution.service';
import { DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY } from '../../../personalization/contracts';
import { assignmentsOf, catalogService, row, TENANT } from '../../../document-template/resolution/__tests__/fixtures/template-catalog';
import { visitBranchWorkflow } from '../../../document-template/resolution/__tests__/fixtures/visit-branch-workflow';

const WORKFLOW = 'arcaai-bren-consultation';
const NEW_VISIT = 'arcaai-bren-soap-new-visit';
const REVISIT = 'arcaai-bren-soap-revisit';
const DOC = 'doctor-t3';
const DEPT = 'dept-bren';

function build(
  options: { rows?: ReturnType<typeof row>[]; assignmentSlug?: string | null; source?: 'department' | 'tenant' | 'platform-default' } = {},
) {
  const { service: templates } = catalogService([
    { slug: NEW_VISIT },
    { slug: REVISIT },
    { slug: 'doctor-pick' },
    { slug: 'clinic-binding' },
    { slug: 'clinic-default', isDefault: true },
  ]);
  const definitions = {
    findPublishedBySlug: vi.fn(async (_t: string, slug: string) =>
      slug === WORKFLOW ? { compiledConfig: visitBranchWorkflow(WORKFLOW, TENANT, { newVisit: NEW_VISIT, revisit: REVISIT }) } : null,
    ),
  };
  const assignments = {
    resolve: vi.fn(async () => ({
      workflowDefinitionSlug: options.assignmentSlug === undefined ? WORKFLOW : options.assignmentSlug,
      source: options.source ?? 'department',
      selector: [],
    })),
  };
  const resolver = new DocumentTemplateResolutionService(assignmentsOf(options.rows ?? []) as never, templates);
  const resolve = vi.spyOn(resolver, 'resolveForConsultation');
  const service = new ExpectedNoteTemplateService(definitions as never, assignments as never, templates, resolver);
  return { service, resolve };
}

const consultation = (overrides: Record<string, unknown> = {}) =>
  ({ id: 'c-t3', tenantId: TENANT, doctorId: DOC, departmentId: DEPT, parentConsultationId: null, metadata: null, ...overrides }) as never;

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('TASK-1102 T3 — the expected note template comes from the resolver', () => {
  it('passes the consultation subject and the workflow branch template to the resolver', async () => {
    const { service, resolve } = build();
    await service.forConsultation(consultation({ metadata: { visitType: 'revisit' } }));
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({
        consultationId: 'c-t3',
        tenantId: TENANT,
        doctorId: DOC,
        departmentId: DEPT,
        visitTypeKey: 'revisit',
        workflowTier: 'department',
      }),
      { laneSlug: REVISIT },
    );
  });

  it('an explicit choice is the template conformance enforces', async () => {
    const { service } = build();
    const expected = await service.forConsultation(
      consultation({ metadata: { [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 'doctor-pick', setBy: DOC } } }),
    );
    expect(expected).toMatchObject({ slug: 'doctor-pick', templateId: 'tpl-doctor-pick', sections: [{ key: 'body', title: 'Body of doctor-pick' }] });
  });

  it('a doctor binding is enforced even when no workflow names a template', async () => {
    const { service } = build({ assignmentSlug: null, rows: [row(PipelinePolicyScope.DOCTOR, DOC, '', 'clinic-binding')] });
    expect(await service.forConsultation(consultation())).toMatchObject({ slug: 'clinic-binding', workflowDefinitionSlug: '' });
  });

  it('the tenant default is NOT enforced (AC-6) — nothing to conform to', async () => {
    const { service } = build({ assignmentSlug: null });
    expect(await service.forConsultation(consultation())).toBeNull();
  });

  it('a DEPARTMENT-sourced workflow template beats a tenant row (OD-1 S2)', async () => {
    const { service } = build({ source: 'department', rows: [row(PipelinePolicyScope.TENANT, null, '', 'clinic-binding')] });
    expect(await service.forConsultation(consultation())).toMatchObject({ slug: NEW_VISIT, workflowDefinitionSlug: WORKFLOW });
  });

  it('a TENANT-sourced workflow template loses to a tenant row', async () => {
    const { service } = build({ source: 'tenant', rows: [row(PipelinePolicyScope.TENANT, null, '', 'clinic-binding')] });
    expect(await service.forConsultation(consultation())).toMatchObject({ slug: 'clinic-binding' });
  });

  // W4 B4 — a consultation WITHOUT the `workflowTier` marker (opened before TASK-1102, or stamping
  // failed) derives its workflow's tier the way open does, instead of defaulting to the tenant tier.
  it('W4 B4 — a governing run without a tier marker: the tier is derived from the assignment cascade (department)', async () => {
    const { service, resolve } = build({ rows: [row(PipelinePolicyScope.TENANT, null, '', 'clinic-binding')] });
    const expected = await service.forConsultation(
      consultation({
        metadata: { governingEngine: { engine: TENANT_WORKFLOW_GOVERNS_MARKER, workflowRunId: 'r', workflowDefinitionSlug: WORKFLOW } },
      }),
    );
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ workflowTier: 'department' }), { laneSlug: NEW_VISIT });
    // OD-1 S2: the department workflow's template beats the tenant row.
    expect(expected).toMatchObject({ slug: NEW_VISIT });
  });

  it('W4 B4 — a governing run whose workflow the cascade no longer names, no sets read: no tier (tenant placement)', async () => {
    const { service, resolve } = build({ assignmentSlug: 'another-workflow', rows: [row(PipelinePolicyScope.TENANT, null, '', 'clinic-binding')] });
    await service.forConsultation(
      consultation({
        metadata: { governingEngine: { engine: TENANT_WORKFLOW_GOVERNS_MARKER, workflowRunId: 'r', workflowDefinitionSlug: WORKFLOW } },
      }),
    );
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ workflowTier: null }), { laneSlug: NEW_VISIT });
  });

  it('W4 B4 — a SELECTED workflow without a tier marker: department-set membership makes it explicit-department', async () => {
    const { service, resolve } = build({ rows: [row(PipelinePolicyScope.TENANT, null, '', 'clinic-binding')] });
    const assignments = (service as unknown as { assignments: Record<string, unknown> }).assignments;
    assignments.listWorkflowSets = vi.fn(async () => ({ department: [{ slug: WORKFLOW, isDefault: false }], tenant: [] }));
    const expected = await service.forConsultation(consultation({ metadata: { workflowSelection: { workflowDefinitionSlug: WORKFLOW } } }));
    expect(assignments.listWorkflowSets).toHaveBeenCalledWith(TENANT, 'core', DEPT);
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ workflowTier: 'explicit-department' }), { laneSlug: NEW_VISIT });
    expect(expected).toMatchObject({ slug: NEW_VISIT });
  });

  it('W4 B4 — a SELECTED workflow in the tenant set only: explicit-tenant (the tenant row wins)', async () => {
    const { service, resolve } = build({ rows: [row(PipelinePolicyScope.TENANT, null, '', 'clinic-binding')] });
    const assignments = (service as unknown as { assignments: Record<string, unknown> }).assignments;
    assignments.listWorkflowSets = vi.fn(async () => ({ department: [], tenant: [{ slug: WORKFLOW, isDefault: true }] }));
    const expected = await service.forConsultation(consultation({ metadata: { workflowSelection: { workflowDefinitionSlug: WORKFLOW } } }));
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ workflowTier: 'explicit-tenant' }), { laneSlug: NEW_VISIT });
    expect(expected).toMatchObject({ slug: 'clinic-binding' });
  });

  it('W4 B4 — a stamped tier marker wins: nothing is derived', async () => {
    const { service, resolve } = build({ rows: [row(PipelinePolicyScope.TENANT, null, '', 'clinic-binding')] });
    const assignments = (service as unknown as { assignments: { resolve: ReturnType<typeof vi.fn> } }).assignments;
    await service.forConsultation(
      consultation({
        metadata: {
          workflowTier: 'tenant',
          governingEngine: { engine: TENANT_WORKFLOW_GOVERNS_MARKER, workflowRunId: 'r', workflowDefinitionSlug: WORKFLOW },
        },
      }),
    );
    expect(assignments.resolve).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ workflowTier: 'tenant' }), { laneSlug: NEW_VISIT });
  });

  it('a failed workflow lookup still resolves the rows (no workflow template)', async () => {
    const { service } = build({ rows: [row(PipelinePolicyScope.DOCTOR, DOC, '', 'clinic-binding')] });
    (service as unknown as { assignments: { resolve: ReturnType<typeof vi.fn> } }).assignments.resolve.mockRejectedValueOnce(new Error('db down'));
    expect(await service.forConsultation(consultation())).toMatchObject({ slug: 'clinic-binding' });
  });
});

describe('TASK-1102 T3 — conformNoteForConsultation carries the provenance it enforced against', () => {
  const NOTE = '## Subjective\nFeels better.';

  it('conforms to the explicit choice and returns the resolution', async () => {
    const { service, resolve } = build();
    const result = await conformNoteForConsultation(
      service,
      consultation({ metadata: { [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 'doctor-pick' } } }),
      NOTE,
    );
    expect(result.expected).toMatchObject({ slug: 'doctor-pick' });
    expect(result.resolution).toMatchObject({
      slug: 'doctor-pick',
      resolvedFrom: 'explicit',
      resolvedVia: 'choice',
      documentTemplateVersionId: 'ver-doctor-pick-1',
    });
    // ONE resolution per write, not one for the provenance and another for the conformance.
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('returns the provenance of an UNENFORCED resolution too, and leaves the note unchanged', async () => {
    const { service } = build({ assignmentSlug: null });
    const result = await conformNoteForConsultation(service, consultation(), NOTE);
    expect(result.expected).toBeNull();
    expect(result.content).toBe(NOTE);
    expect(result.resolution).toMatchObject({ slug: 'clinic-default', resolvedFrom: 'tenant', resolvedVia: 'tenant-default', enforced: false });
  });

  it('a resolver without the resolution read (older host / double) answers resolution null', async () => {
    const legacy = { forConsultation: vi.fn(async () => null) };
    const result = await conformNoteForConsultation(legacy, consultation(), NOTE);
    expect(result.resolution).toBeNull();
    expect(legacy.forConsultation).toHaveBeenCalledTimes(1);
  });

  it('an unwired resolver keeps the legacy path (resolution null, forConsultation as before)', async () => {
    const definitions = { findPublishedBySlug: vi.fn(async () => null) };
    const assignments = { resolve: vi.fn(async () => ({ workflowDefinitionSlug: null, source: 'tenant', selector: [] })) };
    const service = new ExpectedNoteTemplateService(definitions as never, assignments as never, catalogService([]).service);
    const result = await conformNoteForConsultation(service, consultation(), NOTE);
    expect(result).toMatchObject({ expected: null, resolution: null, content: NOTE });
  });
});
