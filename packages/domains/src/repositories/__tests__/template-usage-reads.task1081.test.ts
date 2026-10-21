/**
 * TASK-1081 — the three reads behind "where is this template used".
 *
 * Agents and workflow definitions bind a prompt / document template INSIDE a JSON column
 * (`Agent.instruction`, `WorkflowDefinition.graph`), so there is no stamped, indexable column to
 * filter on. The reads therefore narrow to the caller's tenant and to live (ENABLED) rows, and
 * project ONLY the identity scalars plus the one JSON column the matcher walks — never the other
 * heavy bodies (`compiledConfig`, `validationReport`, …).
 */
import { describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { AgentRepository } from '../generated/core/AgentRepository';
import { DepartmentRepository } from '../generated/core/DepartmentRepository';
import { WorkflowDefinitionRepository } from '../generated/core/WorkflowDefinitionRepository';
import { ResourceStatusType, WorkflowDefinitionStatus } from '../../enums';

const TENANT = '50000000-0000-0000-0000-000000000000';
const OTHER = '50000000-0000-0000-0000-000000000009';

describe('AgentRepository.findInstructionRowsForTenant', () => {
  function makeRepo(rows: Record<string, unknown>[]) {
    const delegate = { findMany: vi.fn().mockResolvedValue(rows) };
    const uow = { getDatabaseService: () => ({ agent: delegate }) };
    return { repo: new AgentRepository(uow as never), delegate };
  }

  it('selects identity + instruction only, for the tenant\'s live rows, ordered by slug then version', async () => {
    const { repo, delegate } = makeRepo([
      { tenantId: TENANT, slug: 'scribe', versionNumber: 2, status: WorkflowDefinitionStatus.PUBLISHED, instruction: { promptTemplateId: 'p1' } },
    ]);

    const result = await repo.findInstructionRowsForTenant(TENANT);

    expect(result).toEqual([{ slug: 'scribe', versionNumber: 2, status: WorkflowDefinitionStatus.PUBLISHED, instruction: { promptTemplateId: 'p1' } }]);
    const args = delegate.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({ tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED });
    expect(args.select).toEqual({ tenantId: true, slug: true, versionNumber: true, status: true, instruction: true });
    expect(args.orderBy).toEqual([{ slug: 'asc' }, { versionNumber: 'desc' }]);
  });

  it('drops a row from another tenant (defence in depth when the CLS tenant was absent)', async () => {
    const { repo } = makeRepo([
      { tenantId: OTHER, slug: 'theirs', versionNumber: 1, status: WorkflowDefinitionStatus.DRAFT, instruction: null },
      { tenantId: TENANT, slug: 'mine', versionNumber: 1, status: WorkflowDefinitionStatus.DRAFT, instruction: null },
    ]);

    const result = await repo.findInstructionRowsForTenant(TENANT);

    expect(result.map((row) => row.slug)).toEqual(['mine']);
  });
});

describe('WorkflowDefinitionRepository.findGraphRowsForTenant', () => {
  function makeRepo(rows: Record<string, unknown>[]) {
    const delegate = { findMany: vi.fn().mockResolvedValue(rows) };
    const uow = { getDatabaseService: () => ({ workflowDefinition: delegate }) };
    return { repo: new WorkflowDefinitionRepository(uow as never), delegate };
  }

  it('selects identity + graph only, for the tenant\'s live rows', async () => {
    const { repo, delegate } = makeRepo([
      { id: 'wf-3', tenantId: TENANT, slug: 'soap', versionNumber: 3, status: WorkflowDefinitionStatus.DRAFT, graph: { nodes: [] } },
    ]);

    const result = await repo.findGraphRowsForTenant(TENANT);

    expect(result).toEqual([{ id: 'wf-3', slug: 'soap', versionNumber: 3, status: WorkflowDefinitionStatus.DRAFT, graph: { nodes: [] } }]);
    const args = delegate.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({ tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED });
    expect(args.select).toEqual({ id: true, tenantId: true, slug: true, versionNumber: true, status: true, graph: true });
  });

  it('drops a row from another tenant', async () => {
    const { repo } = makeRepo([{ tenantId: OTHER, slug: 'theirs', versionNumber: 1, status: WorkflowDefinitionStatus.DRAFT, graph: {} }]);

    expect(await repo.findGraphRowsForTenant(TENANT)).toEqual([]);
  });
});

describe('DepartmentRepository.findReferencingPromptTemplate', () => {
  function makeRepo(rows: Record<string, unknown>[]) {
    const delegate = { findMany: vi.fn().mockResolvedValue(rows) };
    const uow = { getDatabaseService: () => ({ department: delegate }) };
    return { repo: new DepartmentRepository(uow as never), delegate };
  }

  it('matches any of the four prompt slots, in ONE query scoped to the tenant', async () => {
    const { repo, delegate } = makeRepo([]);

    await repo.findReferencingPromptTemplate(TENANT, 'tpl-1', null);

    expect(delegate.findMany).toHaveBeenCalledTimes(1);
    const where = delegate.findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(TENANT);
    expect(where.resourceStatus).toBe(ResourceStatusType.ENABLED);
    expect(where.OR).toEqual([
      { preSummaryPromptId: 'tpl-1' },
      { newPatientPromptId: 'tpl-1' },
      { revisitPromptId: 'tpl-1' },
      { dnaWritingStylePromptId: 'tpl-1' },
    ]);
  });

  it('also matches the department the template is itself the default for', async () => {
    const { repo, delegate } = makeRepo([]);

    await repo.findReferencingPromptTemplate(TENANT, 'tpl-1', 'dept-9');

    expect(delegate.findMany.mock.calls[0][0].where.OR).toContainEqual({ id: 'dept-9' });
  });

  it('drops a department that belongs to another tenant', async () => {
    const { repo } = makeRepo([
      { id: 'd1', tenantId: OTHER, name: 'Theirs', code: 'T', resourceStatus: ResourceStatusType.ENABLED },
    ]);

    expect(await repo.findReferencingPromptTemplate(TENANT, 'tpl-1', null)).toEqual([]);
  });
});
