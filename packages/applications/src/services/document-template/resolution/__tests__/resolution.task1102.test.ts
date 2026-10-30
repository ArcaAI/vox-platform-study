/**
 * TASK-1102 T2 (L-RES) — `DocumentTemplateResolutionService.resolveForConsultation`, the ONE
 * template resolver (AC-2, AC-4, AC-6, AC-7 read side).
 *
 * Order (AC-2): explicit choice → DOCTOR + department → DOCTOR general → DEPARTMENT row →
 * department-tier workflow template → TENANT row → tenant-tier workflow template → tenant
 * `isDefault` → built-in SOAP. Inside each step the exact visit type is tried before `''`.
 *
 * Servability is the PRODUCTION check: the catalog is a real `DocumentTemplateService`.
 */
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentTemplateStatus, PipelinePolicyScope } from '@arcaai/domains';

import { DocumentTemplateResolutionService, BUILTIN_DOCUMENT_TEMPLATE } from '../document-template-resolution.service';
import type { PersonalizationSubject, WorkflowTier } from '../../../personalization/contracts';
import { DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY } from '../../../personalization/contracts';
import { SOAP_NOTE_SLUG } from '../../platform-document-shapes';
import { assignmentsOf, catalogService, row, TENANT } from './fixtures/template-catalog';

const { DOCTOR, DEPARTMENT, TENANT: TENANT_SCOPE } = PipelinePolicyScope;
const DOC = 'doctor-1102';
const DEPT = 'dept-surgery';
const OTHER_DEPT = 'dept-medicine';

const ALL_SLUGS = [
  'explicit',
  'doc-dept-exact',
  'doc-dept-any',
  'doc-general-exact',
  'doc-general-any',
  'dept-exact',
  'dept-any',
  'workflow',
  'tenant-exact',
  'tenant-any',
  'tenant-default',
  'other-dept-doctor',
];

function subject(overrides: Partial<PersonalizationSubject> = {}): PersonalizationSubject {
  return {
    consultationId: 'consultation-1102',
    tenantId: TENANT,
    doctorId: DOC,
    departmentId: DEPT,
    visitTypeKey: 'revisit',
    workflowTier: 'department',
    metadata: null,
    ...overrides,
  };
}

const withChoice = (slug: string) => ({ [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug, setBy: DOC } });

function build(rows: ReturnType<typeof row>[], catalog = ALL_SLUGS.map((slug) => ({ slug, isDefault: slug === 'tenant-default' }))) {
  const { service: templates } = catalogService(catalog);
  const assignments = assignmentsOf(rows);
  const resolver = new DocumentTemplateResolutionService(assignments as never, templates);
  return { resolver, assignments, templates };
}

/** Every tier populated: each case removes one more row from the top. */
const FULL_ROWS = () => [
  row(DOCTOR, DOC, 'revisit', 'doc-dept-exact', DEPT),
  row(DOCTOR, DOC, '', 'doc-dept-any', DEPT),
  row(DOCTOR, DOC, 'revisit', 'doc-general-exact'),
  row(DOCTOR, DOC, '', 'doc-general-any'),
  row(DEPARTMENT, DEPT, 'revisit', 'dept-exact'),
  row(DEPARTMENT, DEPT, '', 'dept-any'),
  row(TENANT_SCOPE, null, 'revisit', 'tenant-exact'),
  row(TENANT_SCOPE, null, '', 'tenant-any'),
];

afterEach(() => vi.restoreAllMocks());

describe('TASK-1102 T2 — the AC-2 order, exact before any inside each step', () => {
  // Department-tier workflow: its template sits between the department rows and the tenant rows.
  const steps: Array<[string, string, string, string, string | null]> = [
    // [expected slug, resolvedFrom, resolvedVia, matched key | null — after removing every row above]
    ['explicit', 'explicit', 'choice', 'n/a', null],
    ['doc-dept-exact', 'doctor', 'binding', 'revisit', null],
    ['doc-dept-any', 'doctor', 'binding', '', null],
    ['doc-general-exact', 'doctor', 'binding', 'revisit', null],
    ['doc-general-any', 'doctor', 'binding', '', null],
    ['dept-exact', 'department', 'binding', 'revisit', null],
    ['dept-any', 'department', 'binding', '', null],
    ['workflow', 'department', 'workflow', 'n/a', null],
    ['tenant-exact', 'tenant', 'binding', 'revisit', null],
    ['tenant-any', 'tenant', 'binding', '', null],
    ['tenant-default', 'tenant', 'tenant-default', 'n/a', null],
    [SOAP_NOTE_SLUG, 'default', 'builtin', 'n/a', null],
  ];

  it.each(steps.map((step, index) => [index, ...step] as const))('step %i resolves %s (%s / %s)', async (index, slug, from, via, matched) => {
    let rows = FULL_ROWS();
    // Peel the rows (and the choice / workflow / default) above this step away.
    const removed = new Set(steps.slice(0, index).map(([s]) => s));
    rows = rows.filter((r) => !removed.has(r.documentTemplateSlug));
    const catalog = ALL_SLUGS.filter((s) => !(s === 'tenant-default' && removed.has('tenant-default'))).map((s) => ({
      slug: s,
      isDefault: s === 'tenant-default',
    }));
    const { resolver } = build(rows, catalog);

    const result = await resolver.resolveForConsultation(subject({ metadata: removed.has('explicit') ? null : withChoice('explicit') }), {
      laneSlug: removed.has('workflow') ? null : 'workflow',
    });

    expect(result.slug).toBe(slug);
    expect(result.resolvedFrom).toBe(from);
    expect(result.resolvedVia).toBe(via);
    expect(result.matchedVisitTypeKey).toBe(matched === 'n/a' ? null : matched);
    expect(result.visitTypeKey).toBe('revisit');
  });

  it('a doctor "any" row beats a department EXACT row — the tier order is strict (OD-6)', async () => {
    const { resolver } = build([row(DOCTOR, DOC, '', 'doc-general-any'), row(DEPARTMENT, DEPT, 'revisit', 'dept-exact')]);
    const result = await resolver.resolveForConsultation(subject());
    expect(result).toMatchObject({ slug: 'doc-general-any', resolvedFrom: 'doctor', resolvedVia: 'binding', matchedVisitTypeKey: '' });
  });

  it('a doctor row for ANOTHER department is not the doctor+department step, and is not general either', async () => {
    const { resolver } = build([row(DOCTOR, DOC, 'revisit', 'other-dept-doctor', OTHER_DEPT), row(DEPARTMENT, DEPT, '', 'dept-any')]);
    const result = await resolver.resolveForConsultation(subject());
    expect(result.slug).toBe('dept-any');
  });

  it('the other visit type is never borrowed: a new-visit row does not serve a revisit', async () => {
    const { resolver } = build([row(DOCTOR, DOC, 'new-visit', 'doc-general-exact'), row(TENANT_SCOPE, null, '', 'tenant-any')]);
    const result = await resolver.resolveForConsultation(subject());
    expect(result.slug).toBe('tenant-any');
  });

  it('a consultation with no department skips the department-scoped steps', async () => {
    const { resolver, assignments } = build([row(DOCTOR, DOC, 'revisit', 'doc-dept-exact', DEPT), row(TENANT_SCOPE, null, '', 'tenant-any')]);
    const result = await resolver.resolveForConsultation(subject({ departmentId: null }));
    expect(result.slug).toBe('tenant-any');
    expect(assignments.findCandidates).toHaveBeenCalledWith(TENANT, { doctorId: DOC, departmentId: null });
  });

  it('reads the candidate rows ONCE per resolution', async () => {
    const { resolver, assignments } = build([]);
    await resolver.resolveForConsultation(subject(), { laneSlug: null });
    expect(assignments.findCandidates).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-1102 T2 — where the workflow template sits follows the workflow`s tier (OD-1 D)', () => {
  it('OD-1 S2: a TENANT row never beats a DEPARTMENT-tier workflow template', async () => {
    const { resolver } = build([row(TENANT_SCOPE, null, 'revisit', 'tenant-exact')]);
    const result = await resolver.resolveForConsultation(subject({ workflowTier: 'department' }), { laneSlug: 'workflow' });
    expect(result).toMatchObject({ slug: 'workflow', resolvedFrom: 'department', resolvedVia: 'workflow', enforced: true });
  });

  it('a picked workflow from the department set keeps the department tier (explicit-department)', async () => {
    const { resolver } = build([row(TENANT_SCOPE, null, '', 'tenant-any')]);
    const result = await resolver.resolveForConsultation(subject({ workflowTier: 'explicit-department' }), { laneSlug: 'workflow' });
    expect(result).toMatchObject({ slug: 'workflow', resolvedFrom: 'department' });
  });

  it.each<[WorkflowTier | null]>([['tenant'], ['explicit-tenant'], ['platform'], [null]])(
    'a %s-tier workflow template sits BELOW the tenant row and ABOVE isDefault',
    async (tier) => {
      const withRow = build([row(TENANT_SCOPE, null, '', 'tenant-any')]);
      expect((await withRow.resolver.resolveForConsultation(subject({ workflowTier: tier }), { laneSlug: 'workflow' })).slug).toBe('tenant-any');

      const noRow = build([]);
      const result = await noRow.resolver.resolveForConsultation(subject({ workflowTier: tier }), { laneSlug: 'workflow' });
      expect(result).toMatchObject({ slug: 'workflow', resolvedFrom: 'tenant', resolvedVia: 'workflow' });
    },
  );

  it('a department row still beats a department-tier workflow template', async () => {
    const { resolver } = build([row(DEPARTMENT, DEPT, '', 'dept-any')]);
    const result = await resolver.resolveForConsultation(subject({ workflowTier: 'department' }), { laneSlug: 'workflow' });
    expect(result.slug).toBe('dept-any');
  });
});

describe('TASK-1102 T2 — the sticky explicit choice (AC-7 read side)', () => {
  it('wins over every binding, is enforced, and reports the override', async () => {
    const { resolver } = build(FULL_ROWS());
    const result = await resolver.resolveForConsultation(subject({ metadata: withChoice('explicit') }), { laneSlug: 'workflow' });
    expect(result).toMatchObject({ slug: 'explicit', resolvedFrom: 'explicit', resolvedVia: 'choice', overrideSlug: 'explicit', enforced: true });
    expect(result.templateId).toBe('tpl-explicit');
    expect(result.documentTemplateVersionId).toBe('ver-explicit-1');
  });

  it('a STALE choice (no longer servable) falls through to the chain with a warn, and still reports what was chosen', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { resolver } = build(
      [row(DOCTOR, DOC, '', 'doc-general-any')],
      [{ slug: 'explicit', status: DocumentTemplateStatus.DRAFT }, { slug: 'doc-general-any' }],
    );
    const result = await resolver.resolveForConsultation(subject({ metadata: withChoice('explicit') }));
    expect(result).toMatchObject({ slug: 'doc-general-any', resolvedFrom: 'doctor', overrideSlug: 'explicit' });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ consultationId: 'consultation-1102', step: 'explicit', reason: 'rejected' }));
  });

  it('a choice of the BUILT-IN default is honoured even though the tenant has no such row', async () => {
    const { resolver } = build(FULL_ROWS());
    const result = await resolver.resolveForConsultation(subject({ metadata: withChoice(SOAP_NOTE_SLUG) }));
    expect(result).toMatchObject({ slug: SOAP_NOTE_SLUG, templateId: null, resolvedFrom: 'explicit', resolvedVia: 'choice', enforced: true });
  });

  it('a malformed marker reads as no choice', async () => {
    const { resolver } = build([row(TENANT_SCOPE, null, '', 'tenant-any')]);
    const result = await resolver.resolveForConsultation(subject({ metadata: { [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: 42 } } }));
    expect(result).toMatchObject({ slug: 'tenant-any', overrideSlug: null });
  });
});

describe('TASK-1102 T2 — rot: an unservable candidate is skipped, never served', () => {
  it.each([
    ['DRAFT', { status: DocumentTemplateStatus.DRAFT }],
    ['no pin', { pinnedVersionNumber: null }],
    ['missing from the catalog', null],
  ])('a matched row whose template is %s is skipped with a warn naming the step', async (_label, spec) => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const catalog = [...(spec ? [{ slug: 'doc-general-any', ...spec }] : []), { slug: 'dept-any' }];
    const { resolver } = build([row(DOCTOR, DOC, '', 'doc-general-any'), row(DEPARTMENT, DEPT, '', 'dept-any')], catalog);

    const result = await resolver.resolveForConsultation(subject());

    expect(result.slug).toBe('dept-any');
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ step: 'doctor/general/any', reason: 'rejected', tenantId: TENANT }));
  });

  it('a workflow template that rotted resolves the BUILT-IN shape, not the tenant default (the bind was explicit)', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { resolver } = build(
      [],
      [
        { slug: 'workflow', status: DocumentTemplateStatus.DRAFT },
        { slug: 'tenant-default', isDefault: true },
      ],
    );
    const result = await resolver.resolveForConsultation(subject({ workflowTier: 'tenant' }), { laneSlug: 'workflow' });
    expect(result).toMatchObject({ slug: SOAP_NOTE_SLUG, templateId: null, resolvedFrom: 'default', resolvedVia: 'builtin', enforced: false });
  });

  it('...but a TENANT row below a rotted department-tier workflow still applies', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { resolver } = build(
      [row(TENANT_SCOPE, null, '', 'tenant-any')],
      [{ slug: 'workflow', status: DocumentTemplateStatus.DRAFT }, { slug: 'tenant-any' }],
    );
    const result = await resolver.resolveForConsultation(subject({ workflowTier: 'department' }), { laneSlug: 'workflow' });
    expect(result.slug).toBe('tenant-any');
  });
});

describe('TASK-1102 T2 — never throws', () => {
  it('a failing candidate read skips the row steps and keeps walking', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service: templates } = catalogService([{ slug: 'tenant-default', isDefault: true }]);
    const resolver = new DocumentTemplateResolutionService(assignmentsOf(async () => Promise.reject(new Error('db down'))) as never, templates);
    const result = await resolver.resolveForConsultation(subject());
    expect(result).toMatchObject({ slug: 'tenant-default', resolvedVia: 'tenant-default' });
  });

  it('a catalog that throws on every call resolves the built-in shape', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const templates = { resolveForGeneration: vi.fn(async () => Promise.reject(new Error('boom'))) };
    const resolver = new DocumentTemplateResolutionService(assignmentsOf([row(TENANT_SCOPE, null, '', 'tenant-any')]) as never, templates);
    const result = await resolver.resolveForConsultation(subject({ metadata: withChoice('explicit') }), { laneSlug: 'workflow' });
    expect(result).toMatchObject({ slug: SOAP_NOTE_SLUG, resolvedFrom: 'default', resolvedVia: 'builtin', overrideSlug: 'explicit' });
  });

  it('a subject that is not even well-formed resolves the built-in shape', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { resolver } = build([]);
    const result = await resolver.resolveForConsultation(null as never);
    expect(result).toMatchObject({ slug: SOAP_NOTE_SLUG, resolvedVia: 'builtin' });
  });

  it('the built-in shape is the SOAP note, compiled', () => {
    expect(BUILTIN_DOCUMENT_TEMPLATE).toMatchObject({ templateId: null, slug: SOAP_NOTE_SLUG, versionNumber: null, documentTemplateVersionId: null });
    expect(BUILTIN_DOCUMENT_TEMPLATE.compiled.sectionKeys.length).toBeGreaterThan(0);
  });
});

describe('TASK-1102 T2 — AC-6 enforcement and AC-4 provenance', () => {
  it.each([
    ['choice', { metadata: withChoice('explicit') }, null, [], true],
    ['binding', {}, null, [row(TENANT_SCOPE, null, '', 'tenant-any')], true],
    ['workflow', {}, 'workflow', [], true],
    ['tenant-default', {}, null, [], false],
  ] as const)('resolvedVia %s ⇒ enforced %s', async (via, overrides, laneSlug, rows, enforced) => {
    const { resolver } = build([...rows]);
    const result = await resolver.resolveForConsultation(subject(overrides), { laneSlug });
    expect(result.resolvedVia).toBe(via);
    expect(result.enforced).toBe(enforced);
  });

  it('builtin ⇒ not enforced', async () => {
    const { resolver } = build([], []);
    const result = await resolver.resolveForConsultation(subject());
    expect(result).toMatchObject({ resolvedVia: 'builtin', enforced: false, name: 'SOAP Note' });
  });

  it('carries the template name from the pinned version', async () => {
    const { resolver } = build([row(TENANT_SCOPE, null, '', 'tenant-any')]);
    expect((await resolver.resolveForConsultation(subject())).name).toBe('Title tenant-any');
  });

  it('an empty visit-type key tries only the "any" row of each step', async () => {
    const { resolver } = build([row(TENANT_SCOPE, null, 'revisit', 'tenant-exact'), row(TENANT_SCOPE, null, '', 'tenant-any')]);
    const result = await resolver.resolveForConsultation(subject({ visitTypeKey: '' }));
    expect(result).toMatchObject({ slug: 'tenant-any', matchedVisitTypeKey: '' });
  });
});

// TASK-1102 W3 integration — the console resolve preview needs to tell a doctor's department
// binding from their general one: `matchedDepartmentId` names the department the winning row matched on.
describe('TASK-1102 — matchedDepartmentId', () => {
  it.each([
    ['the doctor\'s department binding', [row(DOCTOR, DOC, 'revisit', 'doc-dept-exact', DEPT)], 'doc-dept-exact', DEPT],
    ['the doctor\'s general binding', [row(DOCTOR, DOC, 'revisit', 'doc-general-exact')], 'doc-general-exact', null],
    ['the department row', [row(DEPARTMENT, DEPT, '', 'dept-any')], 'dept-any', DEPT],
    ['the tenant row', [row(TENANT_SCOPE, null, '', 'tenant-any')], 'tenant-any', null],
  ])('%s → %s', async (_label, rows, slug, expected) => {
    const { resolver } = build(rows);

    const resolved = await resolver.resolveForConsultation(subject({ workflowTier: null }));

    expect(resolved.slug).toBe(slug);
    expect(resolved.matchedDepartmentId).toBe(expected);
  });

  it('is null when the built-in floor answers', async () => {
    const { resolver } = build([], []);

    const resolved = await resolver.resolveForConsultation(subject({ workflowTier: null }));

    expect(resolved.resolvedVia).toBe('builtin');
    expect(resolved.matchedDepartmentId).toBeNull();
  });
});
