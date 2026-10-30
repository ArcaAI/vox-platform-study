/**
 * TASK-1102 AC-11 (OD-12) — the dispatcher over department and tenant workflow SETS.
 *
 *  - picker: `listSelectableForConsultation(tenant, departmentId)` = department set ∪ tenant set,
 *    each entry with `tier` and `isDefault`; `isTenantDefault` kept (deprecated);
 *  - gate: an explicit slug outside both sets is 400 `WORKFLOW_NOT_IN_DEPARTMENT`; inside, it
 *    reports `explicit-department` / `explicit-tenant`;
 *  - no slug: department default → tenant default → platform, reported as `department` /
 *    `tenant` / `platform` (the contract's `WorkflowTier`);
 *  - a tenant with NO set at all keeps today's catalogue (no opinion = absent);
 *  - re-dispatch after a department change replaces the governing run only when the slug moved.
 */
import { BadRequestException, Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalizationErrorCode } from '../../../personalization/contracts';
import { ConsultationWorkflowDispatchService } from '../consultation-workflow-dispatch.service';
import { readWorkflowTier, withWorkflowTier, WORKFLOW_TIER_METADATA_KEY } from '../workflow-tier-marker';

const TENANT = 'tenant-1';
const DEPT = 'dept-surgery';

function def(slug: string, name = slug) {
  return { id: `wd-${slug}`, slug, name, description: null, paletteKey: 'core', versionNumber: 1, compiledConfig: { formatVersion: 1, stages: [], checksum: 'x' } };
}

const PUBLISHED = [def('surg-consult'), def('surg-preop'), def('gen-consult'), def('unassigned')];

interface SetEntry {
  slug: string;
  isDefault: boolean;
}

function makeDeps(sets: { department: SetEntry[]; tenant: SetEntry[] }, resolved: { workflowDefinitionSlug: string | null; source: string } = { workflowDefinitionSlug: null, source: 'platform-default' }) {
  return {
    assignments: {
      resolve: vi.fn().mockResolvedValue({ ...resolved, selector: [] }),
      listWorkflowSets: vi.fn(async (_t: string, _p: string, departmentId: string | null) => ({ department: departmentId ? sets.department : [], tenant: sets.tenant })),
    },
    definitionRepository: {
      findActivePublishedByTenant: vi.fn().mockResolvedValue(PUBLISHED),
      findPublishedBySlug: vi.fn(async (_t: string, slug: string) => PUBLISHED.find((d) => d.slug === slug) ?? null),
      findById: vi.fn(),
    },
    consultationRepository: { findById: vi.fn(), update: vi.fn(), updateWithVersion: vi.fn() },
    workflowRunService: { recordRunStarted: vi.fn(), recordRunFinished: vi.fn(), recordRunSuperseded: vi.fn() },
    harnessGateway: { startWorkflowRun: vi.fn(), terminateWorkflowRun: vi.fn() },
    s3Service: { putFile: vi.fn() },
  };
}

function makeService(deps: ReturnType<typeof makeDeps>) {
  return new ConsultationWorkflowDispatchService(
    deps.assignments as never,
    deps.definitionRepository as never,
    deps.consultationRepository as never,
    deps.workflowRunService as never,
    deps.harnessGateway as never,
    deps.s3Service as never,
  );
}

const SETS = {
  department: [
    { slug: 'surg-consult', isDefault: true },
    { slug: 'surg-preop', isDefault: false },
  ],
  tenant: [{ slug: 'gen-consult', isDefault: true }],
};

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

describe('the workflow-tier marker', () => {
  it('round-trips and preserves every other key', () => {
    const metadata = withWorkflowTier({ keep: 1 }, 'explicit-department');
    expect(metadata).toEqual({ keep: 1, [WORKFLOW_TIER_METADATA_KEY]: 'explicit-department' });
    expect(readWorkflowTier(metadata)).toBe('explicit-department');
  });

  it('reads anything malformed as absent', () => {
    expect(readWorkflowTier({ [WORKFLOW_TIER_METADATA_KEY]: 'galaxy' })).toBeNull();
    expect(readWorkflowTier(null)).toBeNull();
  });
});

describe('listSelectableForConsultation — department set ∪ tenant set', () => {
  it('lists the department set then the tenant set, each with tier and isDefault', async () => {
    const deps = makeDeps(SETS, { workflowDefinitionSlug: 'gen-consult', source: 'tenant' });
    const { data } = await makeService(deps).listSelectableForConsultation(TENANT, DEPT);

    expect(data.map(({ slug, tier, isDefault, isTenantDefault }) => ({ slug, tier, isDefault, isTenantDefault }))).toEqual([
      { slug: 'surg-consult', tier: 'department', isDefault: true, isTenantDefault: false },
      { slug: 'surg-preop', tier: 'department', isDefault: false, isTenantDefault: false },
      { slug: 'gen-consult', tier: 'tenant', isDefault: true, isTenantDefault: true },
    ]);
    expect(deps.assignments.listWorkflowSets).toHaveBeenCalledWith(TENANT, 'core', DEPT);
  });

  it('without a department, lists the tenant set only', async () => {
    const deps = makeDeps(SETS);
    const { data } = await makeService(deps).listSelectableForConsultation(TENANT);
    expect(data.map((d) => [d.slug, d.tier])).toEqual([['gen-consult', 'tenant']]);
  });

  it('a slug in both sets is listed once, at department tier', async () => {
    const deps = makeDeps({ department: [{ slug: 'gen-consult', isDefault: true }], tenant: [{ slug: 'gen-consult', isDefault: true }] });
    const { data } = await makeService(deps).listSelectableForConsultation(TENANT, DEPT);
    expect(data.map((d) => [d.slug, d.tier])).toEqual([['gen-consult', 'department']]);
  });

  it('never lists a set member that is not itself selectable (unpublished)', async () => {
    const deps = makeDeps({ department: [{ slug: 'retired', isDefault: true }], tenant: [{ slug: 'gen-consult', isDefault: true }] });
    const { data } = await makeService(deps).listSelectableForConsultation(TENANT, DEPT);
    expect(data.map((d) => d.slug)).toEqual(['gen-consult']);
  });

  it('a tenant with no set at all keeps today’s catalogue (every selectable definition, tenant tier)', async () => {
    const deps = makeDeps({ department: [], tenant: [] });
    const { data } = await makeService(deps).listSelectableForConsultation(TENANT, DEPT);
    expect(data.map((d) => d.slug)).toEqual(['surg-consult', 'surg-preop', 'gen-consult', 'unassigned']);
    expect(data.every((d) => d.tier === 'tenant' && d.isDefault === false)).toBe(true);
  });
});

describe('chooseGoverningWorkflow — the gate and the tier', () => {
  it('an explicit slug in the department set → explicit-department', async () => {
    const service = makeService(makeDeps(SETS));
    await expect(service.chooseGoverningWorkflow({ tenantId: TENANT, departmentId: DEPT, workflowDefinitionSlug: 'surg-preop' })).resolves.toEqual({
      workflowDefinitionSlug: 'surg-preop',
      workflowTier: 'explicit-department',
    });
  });

  it('an explicit slug in the tenant set → explicit-tenant', async () => {
    const service = makeService(makeDeps(SETS));
    await expect(service.chooseGoverningWorkflow({ tenantId: TENANT, departmentId: DEPT, workflowDefinitionSlug: 'gen-consult' })).resolves.toMatchObject({
      workflowTier: 'explicit-tenant',
    });
  });

  it('an explicit slug outside both sets → 400 WORKFLOW_NOT_IN_DEPARTMENT', async () => {
    const service = makeService(makeDeps(SETS));
    const error = await service.chooseGoverningWorkflow({ tenantId: TENANT, departmentId: DEPT, workflowDefinitionSlug: 'unassigned' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(((error as BadRequestException).getResponse() as { code: string }).code).toBe(PersonalizationErrorCode.WORKFLOW_NOT_IN_DEPARTMENT);
  });

  it('a department-set slug picked for ANOTHER department is outside both sets', async () => {
    const deps = makeDeps(SETS);
    deps.assignments.listWorkflowSets = vi.fn(async () => ({ department: [], tenant: SETS.tenant }));
    const error = await makeService(deps)
      .chooseGoverningWorkflow({ tenantId: TENANT, departmentId: 'dept-other', workflowDefinitionSlug: 'surg-preop' })
      .catch((e: unknown) => e);
    expect(((error as BadRequestException).getResponse() as { code: string }).code).toBe(PersonalizationErrorCode.WORKFLOW_NOT_IN_DEPARTMENT);
  });

  it('a tenant with no set at all accepts any explicit (already gate-checked) slug, at tenant tier', async () => {
    const service = makeService(makeDeps({ department: [], tenant: [] }));
    await expect(service.chooseGoverningWorkflow({ tenantId: TENANT, departmentId: DEPT, workflowDefinitionSlug: 'unassigned' })).resolves.toMatchObject({
      workflowTier: 'explicit-tenant',
    });
  });

  it.each([
    ['department', 'surg-consult', 'department'],
    ['tenant', 'gen-consult', 'tenant'],
    ['platform-default', null, 'platform'],
  ] as const)('no slug: cascade source %s → tier %s', async (source, slug, tier) => {
    const deps = makeDeps(SETS, { workflowDefinitionSlug: slug, source });
    const choice = await makeService(deps).chooseGoverningWorkflow({ tenantId: TENANT, departmentId: DEPT, visitType: 'revisit' });
    expect(choice).toEqual({ workflowDefinitionSlug: slug, workflowTier: tier });
    expect(deps.assignments.resolve).toHaveBeenCalledWith(TENANT, 'core', DEPT, ['visit-type:revisit']);
  });
});

describe('dispatchForConsultation — reports the tier', () => {
  it('reports the cascade tier when no slug was named', async () => {
    const deps = makeDeps(SETS, { workflowDefinitionSlug: 'surg-consult', source: 'department' });
    deps.s3Service = undefined as never;
    const result = await makeService(deps).dispatchForConsultation({ consultationId: 'c-1', tenantId: TENANT, departmentId: DEPT, userId: 'u-1' });
    expect(result.workflowTier).toBe('department');
  });

  it('reports the caller’s tier when it names one', async () => {
    const deps = makeDeps(SETS);
    deps.s3Service = undefined as never;
    const result = await makeService(deps).dispatchForConsultation({
      consultationId: 'c-1',
      tenantId: TENANT,
      departmentId: DEPT,
      userId: 'u-1',
      workflowDefinitionSlug: 'surg-preop',
      workflowTier: 'explicit-department',
    });
    expect(result.workflowTier).toBe('explicit-department');
  });
});

describe('redispatchForDepartmentChange — re-chooses the governing workflow', () => {
  function governed(slug: string) {
    return { id: 'c-1', tenantId: TENANT, version: 4, metadata: { governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-old', workflowDefinitionSlug: slug } } };
  }

  it('does nothing when the new department resolves the same workflow', async () => {
    const deps = makeDeps(SETS, { workflowDefinitionSlug: 'gen-consult', source: 'tenant' });
    deps.consultationRepository.findById = vi.fn().mockResolvedValue(governed('gen-consult'));
    const service = makeService(deps);
    const dispatch = vi.spyOn(service, 'dispatchForConsultation');

    const result = await service.redispatchForDepartmentChange({ consultationId: 'c-1', tenantId: TENANT, departmentId: DEPT, userId: 'u-1' });

    expect(dispatch).not.toHaveBeenCalled();
    expect(deps.harnessGateway.terminateWorkflowRun).not.toHaveBeenCalled();
    expect(result.dispatched).toBe(false);
    expect(result.skippedReason).toBe('unchanged');
  });

  it('starts the new department’s workflow and retires the old run when the slug moved', async () => {
    const deps = makeDeps(SETS, { workflowDefinitionSlug: 'surg-consult', source: 'department' });
    deps.consultationRepository.findById = vi.fn().mockResolvedValue(governed('gen-consult'));
    const service = makeService(deps);
    vi.spyOn(service, 'dispatchForConsultation').mockResolvedValue({
      dispatched: true,
      source: 'department',
      workflowDefinitionSlug: 'surg-consult',
      runId: 'run-new',
      governanceRecorded: true,
      workflowTier: 'department',
    });

    const result = await service.redispatchForDepartmentChange({ consultationId: 'c-1', tenantId: TENANT, departmentId: DEPT, userId: 'u-1' });

    expect(result).toMatchObject({ dispatched: true, runId: 'run-new', workflowTier: 'department' });
    expect(deps.harnessGateway.terminateWorkflowRun).toHaveBeenCalledWith('run-old', expect.objectContaining({ tenantId: TENANT }));
    expect(deps.workflowRunService.recordRunSuperseded).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-old', supersededBy: 'run-new' }));
  });

  it('dispatches for an ungoverned consultation whose new department assigns a workflow', async () => {
    const deps = makeDeps(SETS, { workflowDefinitionSlug: 'surg-consult', source: 'department' });
    deps.consultationRepository.findById = vi.fn().mockResolvedValue({ id: 'c-1', tenantId: TENANT, version: 1, metadata: {} });
    const service = makeService(deps);
    const dispatch = vi.spyOn(service, 'dispatchForConsultation').mockResolvedValue({
      dispatched: true,
      source: 'department',
      workflowDefinitionSlug: 'surg-consult',
      runId: 'run-new',
      governanceRecorded: true,
      workflowTier: 'department',
    });

    await service.redispatchForDepartmentChange({ consultationId: 'c-1', tenantId: TENANT, departmentId: DEPT, userId: 'u-1' });

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ departmentId: DEPT }));
    expect(deps.harnessGateway.terminateWorkflowRun).not.toHaveBeenCalled();
  });

  it('retires the old run and clears the marker when the new department resolves nothing', async () => {
    const deps = makeDeps({ department: [], tenant: [] }, { workflowDefinitionSlug: null, source: 'platform-default' });
    const row = governed('gen-consult');
    deps.consultationRepository.findById = vi.fn().mockResolvedValue(row);
    const service = makeService(deps);

    const result = await service.redispatchForDepartmentChange({ consultationId: 'c-1', tenantId: TENANT, departmentId: DEPT, userId: 'u-1' });

    expect(result.dispatched).toBe(false);
    expect(deps.harnessGateway.terminateWorkflowRun).toHaveBeenCalledWith('run-old', expect.anything());
    const [, saved, version] = deps.consultationRepository.updateWithVersion.mock.calls[0];
    expect((saved as { metadata: Record<string, unknown> }).metadata.governingEngine).toBeUndefined();
    expect(version).toBe(4);
  });
});
