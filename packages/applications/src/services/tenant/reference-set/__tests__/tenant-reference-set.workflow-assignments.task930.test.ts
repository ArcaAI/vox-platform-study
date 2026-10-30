/**
 * TASK-930 §6.3 — the reference set also clones `workflowAssignments`.
 * TASK-1102 (OD-12) — and since a tier may hold SEVERAL workflows per key (exactly one default),
 * it copies EVERY live row of a set with its `isDefault`, keyed on
 * `(scope, paletteKey, selectorKey, workflowDefinitionSlug)`.
 *
 * ## Why the kind exists at all
 *
 * `workflowDefinitions` gives a new tenant the platform's workflows; it does NOT give it the row
 * that says which one runs. `WorkflowAssignmentService.resolve` has no SYSTEM tier — the cascade
 * is `department → tenant → platform-default` — so an unassigned tenant silently falls through to
 * the platform default no matter how good its cloned library is. Cloning the assignment is what
 * makes "provisioned from SYSTEM" mean the tenant actually RUNS the SYSTEM workflow.
 *
 * ## Why TENANT scope only
 *
 * A DEPARTMENT-scope row names a `scopeId` that is a department of the SOURCE tenant. Departments
 * are tenant TOPOLOGY, not content: the id means nothing in the target and there is no slug to
 * re-point it by. Copying one would either dangle or, worse, collide with an unrelated department
 * id. So DEPARTMENT rows are skipped, and — because a silent skip is how a tenant ends up missing
 * a routing rule nobody can explain — the skip is stated in `warnings`.
 *
 * ## Why the write is direct (TASK-1102)
 *
 * `WorkflowAssignmentService.upsert` addresses ONE row per key, so it can neither add a sibling nor
 * carry `isDefault`. The copy therefore writes through the repository, factory and WORM change row
 * itself, after checking the slug resolves to a PUBLISHED definition on the palette in the tenant.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PipelinePolicyScope } from '@arcaai/domains';
import { REFERENCE_SET_KINDS } from '../ITenantReferenceSetService';
import { TenantReferenceSetService } from '../tenant-reference-set.service';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TENANT = 'tenant-1';

const agentRepository = { findSystemReferences: vi.fn(async () => []) };
const promptTemplateRepository = { findSystemReferences: vi.fn(async () => []) };
const assignmentRepository = { findAllForScope: vi.fn(async () => []), findForScopeSelector: vi.fn(async () => null) };
const workflowDefinitionRepository = {
  findSystemTemplates: vi.fn(async () => []),
  findPublishedBySlug: vi.fn(async (_t: string, slug: string) => ({ slug, paletteKey: 'core' }) as any),
};
const workflowAssignmentRepository = {
  findAll: vi.fn(async () => [] as any[]),
  findAllForScopeSelector: vi.fn(async () => [] as any[]),
  create: vi.fn(async (entity: unknown) => entity),
};
const workflowAssignmentChangeRepository = { create: vi.fn(async (entity: unknown) => entity) };
const contextSchemaRepository = { findAll: vi.fn(async () => []), findByTenantAndSlug: vi.fn(async () => null) };
const documentTemplateRepository = { findAll: vi.fn(async () => []), findByTenantAndSlug: vi.fn(async () => null) };
const documentTemplateVersionRepository = { findByTemplateAndVersionNumber: vi.fn(async () => null) };
const tx = { __tx: true };
const databaseService = { baseClient: { $transaction: vi.fn(async (cb: (t: unknown) => unknown) => cb(tx)) } };
const documentTemplateAssignmentRepository = { findAllForTenant: vi.fn(async () => []), findLiveForKey: vi.fn(async () => null) };

const moduleRef = {
  get: vi.fn(() => {
    throw new Error('not registered');
  }),
};
const cls = {
  get: vi.fn(() => undefined),
  set: vi.fn(),
  getId: vi.fn(() => 'cid'),
  run: vi.fn((optionsOrCallback: unknown, maybeCallback?: unknown) =>
    typeof optionsOrCallback === 'function' ? (optionsOrCallback as () => unknown)() : (maybeCallback as () => unknown)(),
  ),
};
const events = { emit: vi.fn() };

const make = () =>
  new TenantReferenceSetService(
    agentRepository as never,
    promptTemplateRepository as never,
    assignmentRepository as never,
    workflowDefinitionRepository as never,
    workflowAssignmentRepository as never,
    contextSchemaRepository as never,
    documentTemplateRepository as never,
    documentTemplateVersionRepository as never,
    databaseService as never,
    moduleRef as never,
    events as never,
    cls as never,
    documentTemplateAssignmentRepository as never,
    workflowAssignmentChangeRepository as never,
  );

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'wa-1',
  tenantId: SYSTEM,
  scope: PipelinePolicyScope.TENANT,
  scopeId: null,
  paletteKey: 'core',
  workflowDefinitionSlug: 'general-medicine-consultation',
  selectorKey: '',
  isDefault: true,
  ...overrides,
});

const created = () => workflowAssignmentRepository.create.mock.calls.map((call) => call[0] as any);

beforeEach(() => {
  vi.clearAllMocks();
  workflowAssignmentRepository.findAll.mockResolvedValue([]);
  workflowAssignmentRepository.findAllForScopeSelector.mockResolvedValue([]);
  workflowDefinitionRepository.findPublishedBySlug.mockImplementation(async (_t: string, slug: string) => ({ slug, paletteKey: 'core' }) as any);
});

describe('REFERENCE_SET_KINDS (TASK-930 §6.3, TASK-1102)', () => {
  it('carries workflowAssignments immediately AFTER workflowDefinitions, and the document-template bindings last', () => {
    // Order is the whole point: an assignment names a definition slug that must already resolve
    // in the target tenant, exactly as agentAssignments follows agents; a template binding names
    // a slug that must already be servable.
    expect([...REFERENCE_SET_KINDS]).toEqual([
      'contextSchemas',
      'promptTemplates',
      'agents',
      'agentAssignments',
      'documentTemplates',
      'workflowDefinitions',
      'workflowAssignments',
      'documentTemplateAssignments',
    ]);
  });
});

describe('TenantReferenceSetService — workflowAssignments (TASK-930 §6.3, TASK-1102)', () => {
  it('clones every TENANT-scope SYSTEM assignment, keeping the selector, with its WORM change row', async () => {
    workflowAssignmentRepository.findAll.mockResolvedValue([row(), row({ id: 'wa-2', selectorKey: 'new-visit' })]);

    const summary = await make().resync(TENANT, { kinds: ['workflowAssignments'] });

    expect(summary.kinds.workflowAssignments).toEqual({ added: 2, skipped: 0, failed: 0 });
    expect(created()).toEqual([
      expect.objectContaining({ tenantId: TENANT, scope: PipelinePolicyScope.TENANT, scopeId: null, paletteKey: 'core', selectorKey: '', isDefault: true }),
      expect.objectContaining({ selectorKey: 'new-visit', isDefault: true }),
    ]);
    expect(workflowAssignmentChangeRepository.create).toHaveBeenCalledTimes(2);
    const change = workflowAssignmentChangeRepository.create.mock.calls[0]![0] as any;
    expect(change.beforeSlug).toBeNull();
    expect(change.afterSlug).toBe('general-medicine-consultation');
    expect(change.reason).toBe('Provisioned from the platform reference set');
    // Row and change row commit in ONE transaction.
    expect(workflowAssignmentRepository.create).toHaveBeenCalledWith(expect.anything(), tx);
    expect(workflowAssignmentChangeRepository.create).toHaveBeenCalledWith(expect.anything(), tx);
  });

  it('copies EVERY live row of a set, with its isDefault (the default and its siblings)', async () => {
    workflowAssignmentRepository.findAll.mockResolvedValue([
      row({ id: 'wa-sibling', workflowDefinitionSlug: 'pre-op-assessment', isDefault: false }),
      row({ id: 'wa-default' }),
    ]);

    const summary = await make().resync(TENANT, { kinds: ['workflowAssignments'] });

    expect(summary.kinds.workflowAssignments).toEqual({ added: 2, skipped: 0, failed: 0 });
    const rows = created();
    expect(rows.find((r) => r.workflowDefinitionSlug === 'general-medicine-consultation').isDefault).toBe(true);
    expect(rows.find((r) => r.workflowDefinitionSlug === 'pre-op-assessment').isDefault).toBe(false);
  });

  it('leaves a key the tenant DECIDED alone: a row SYSTEM\'s set does not carry means no workflow is added to it', async () => {
    workflowAssignmentRepository.findAll.mockResolvedValue([
      row({ workflowDefinitionSlug: 'platform-version', isDefault: true }),
      row({ id: 'wa-2', workflowDefinitionSlug: 'platform-sibling', isDefault: false }),
    ]);
    workflowAssignmentRepository.findAllForScopeSelector.mockResolvedValue([
      { id: 'tenant-own', workflowDefinitionSlug: 'tenant-own-flow', isDefault: true },
    ]);

    const summary = await make().resync(TENANT, { kinds: ['workflowAssignments'] });

    expect(workflowAssignmentRepository.create).not.toHaveBeenCalled();
    expect(summary.kinds.workflowAssignments).toEqual({ added: 0, skipped: 2, failed: 0 });
  });

  it('fills in an INCOMPLETE set (a repair): the missing sibling lands, and never as a second default', async () => {
    workflowAssignmentRepository.findAll.mockResolvedValue([
      row({ id: 'wa-default' }),
      row({ id: 'wa-sibling', workflowDefinitionSlug: 'pre-op-assessment', isDefault: false }),
    ]);
    workflowAssignmentRepository.findAllForScopeSelector.mockResolvedValue([
      { id: 'already', workflowDefinitionSlug: 'general-medicine-consultation', isDefault: true },
    ]);

    const summary = await make().resync(TENANT, { kinds: ['workflowAssignments'] });

    expect(summary.kinds.workflowAssignments).toEqual({ added: 1, skipped: 1, failed: 0 });
    expect(created()).toEqual([expect.objectContaining({ workflowDefinitionSlug: 'pre-op-assessment', isDefault: false })]);
  });

  it('is missing-only per (scope, palette, selector, slug): a row the tenant already holds is never rewritten', async () => {
    workflowAssignmentRepository.findAll.mockResolvedValue([row()]);
    workflowAssignmentRepository.findAllForScopeSelector.mockResolvedValue([
      { id: 'tenant-owned', workflowDefinitionSlug: 'general-medicine-consultation', isDefault: false },
    ]);

    const summary = await make().resync(TENANT, { kinds: ['workflowAssignments'] });

    expect(workflowAssignmentRepository.create).not.toHaveBeenCalled();
    expect(summary.kinds.workflowAssignments).toEqual({ added: 0, skipped: 1, failed: 0 });
  });

  it('skips DEPARTMENT-scope rows and SAYS SO — a department id is tenant topology, not content', async () => {
    workflowAssignmentRepository.findAll.mockResolvedValue([
      row(),
      row({ id: 'wa-dept', scope: PipelinePolicyScope.DEPARTMENT, scopeId: 'dept-of-the-source-tenant' }),
    ]);

    const summary = await make().resync(TENANT, { kinds: ['workflowAssignments'] });

    expect(created()).toHaveLength(1);
    expect(summary.kinds.workflowAssignments.skipped).toBe(1);
    expect(summary.warnings.some((warning) => /DEPARTMENT/.test(warning))).toBe(true);
  });

  it('isolates a row whose slug has no PUBLISHED definition in the tenant, and names it', async () => {
    workflowAssignmentRepository.findAll.mockResolvedValue([row(), row({ id: 'wa-2', workflowDefinitionSlug: 'not-here' })]);
    workflowDefinitionRepository.findPublishedBySlug.mockImplementation(async (_t: string, slug: string) =>
      slug === 'not-here' ? null : ({ slug, paletteKey: 'core' } as any),
    );

    const summary = await make().resync(TENANT, { kinds: ['workflowAssignments'] });

    expect(summary.kinds.workflowAssignments).toEqual({ added: 1, skipped: 0, failed: 1 });
    expect(summary.warnings.some((warning) => warning.includes('not-here'))).toBe(true);
  });
});
