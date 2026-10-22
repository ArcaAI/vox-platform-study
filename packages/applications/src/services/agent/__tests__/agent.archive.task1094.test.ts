/**
 * TASK-1094 M11 (OD-1) — archive / restore an agent LINEAGE.
 *
 * Archive is soft (`resourceStatus = ARCHIVED` on every live version row of the slug), hidden from
 * the register by default, reversible by `restoreLineage`, and REFUSED (409 `AGENT_IN_USE`, with the
 * blockers listed) while the slug is assigned or referenced by a PUBLISHED workflow definition.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { AgentTask, PipelinePolicyScope, ResourceStatusType, SysEventType, WorkflowDefinitionStatus } from '@arcaai/domains';
import { AgentService } from '../agent.service';

const TENANT = '50000000-0000-0000-0000-000000000000';
const OTHER = '51000000-0000-0000-0000-000000000000';

const clsStore: Record<string, unknown> = { tenantId: TENANT, user: { id: 'user-1', roles: [] } };
const mockClsService = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn(), run: vi.fn() };
const mockEventEmitter = { emit: vi.fn() };
const mockAgentRepository = {
  findAllVersionsBySlug: vi.fn(),
  findAll: vi.fn(),
  update: vi.fn(async (_id: string, entity: unknown) => entity),
};
const mockAssignmentRepository = { findAllVisible: vi.fn(async () => [] as unknown[]) };
const mockWorkflowRepository = { findAll: vi.fn(async () => [] as unknown[]) };
const mockAiModelRepository = { findByTaskTypeSharedRead: vi.fn(async () => []) };

function version(n: number, overrides: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: `a-v${n}`,
    tenantId: TENANT,
    slug: 'scribe',
    name: 'Scribe',
    task: AgentTask.TEXT_GENERATION,
    versionNumber: n,
    status: WorkflowDefinitionStatus.PUBLISHED,
    isActive: n === 1,
    resourceStatus: ResourceStatusType.ENABLED,
    sourceTenantId: null,
    sourceSlug: null,
    tags: [],
    publishedAt: null,
    publishedBy: null,
    modelId: null,
    compiledConfigChecksum: null,
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    ...overrides,
  };
  row.archive = vi.fn((by?: string) => {
    row.resourceStatus = ResourceStatusType.ARCHIVED;
    row.resourceStatusUpdatedBy = by;
    return row;
  });
  row.enable = vi.fn((by?: string) => {
    row.resourceStatus = ResourceStatusType.ENABLED;
    row.resourceStatusUpdatedBy = by;
    return row;
  });
  return row;
}

function workflow(slug: string, agentSlug: string, overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT,
    slug,
    versionNumber: 2,
    status: WorkflowDefinitionStatus.PUBLISHED,
    compiledConfig: { stages: [{ nodes: [{ type: 'core.agent', config: { agentRef: { slug: agentSlug } } }] }] },
    ...overrides,
  };
}

function makeService() {
  const u = undefined as never;
  return new AgentService(
    mockAgentRepository as never,
    {} as never,
    mockAiModelRepository as never,
    mockEventEmitter as never,
    mockClsService as never,
    {} as never,
    u, u, u, u, u, u, u, u, u,
    mockAssignmentRepository as never,
    mockWorkflowRepository as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  clsStore.tenantId = TENANT;
  mockAssignmentRepository.findAllVisible.mockResolvedValue([]);
  mockWorkflowRepository.findAll.mockResolvedValue([]);
  mockAgentRepository.update.mockImplementation(async (_id: string, entity: unknown) => entity);
});

describe('AgentService.archiveLineage', () => {
  it('archives every live version, broadcasts, and returns the count', async () => {
    const rows = [version(2), version(1)];
    mockAgentRepository.findAllVersionsBySlug.mockResolvedValue(rows);

    const result = await makeService().archiveLineage('scribe');

    expect(result).toEqual({ slug: 'scribe', archived: true, versionCount: 2 });
    expect(mockAgentRepository.update).toHaveBeenCalledTimes(2);
    for (const row of rows) expect(row.resourceStatus).toBe(ResourceStatusType.ARCHIVED);
    expect(mockEventEmitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceUpdated,
      expect.objectContaining({ data: expect.objectContaining({ action: 'archive', slug: 'scribe' }) }),
    );
  });

  it('404s an unknown or foreign slug (404-over-403)', async () => {
    mockAgentRepository.findAllVersionsBySlug.mockResolvedValue([]);
    await expect(makeService().archiveLineage('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses with 409 AGENT_IN_USE listing assignments and PUBLISHED workflows that reference the slug', async () => {
    mockAgentRepository.findAllVersionsBySlug.mockResolvedValue([version(1)]);
    mockAssignmentRepository.findAllVisible.mockResolvedValue([
      { tenantId: TENANT, agentSlug: 'scribe', scope: PipelinePolicyScope.TENANT, scopeId: null, task: AgentTask.TEXT_GENERATION, selectorKey: '' },
      { tenantId: OTHER, agentSlug: 'scribe', scope: PipelinePolicyScope.TENANT, scopeId: null, task: AgentTask.TEXT_GENERATION, selectorKey: '' },
      { tenantId: TENANT, agentSlug: 'other', scope: PipelinePolicyScope.TENANT, scopeId: null, task: AgentTask.TEXT_GENERATION, selectorKey: '' },
    ]);
    mockWorkflowRepository.findAll.mockResolvedValue([workflow('soap', 'scribe'), workflow('other-wf', 'other'), workflow('foreign', 'scribe', { tenantId: OTHER })]);

    const error = await makeService().archiveLineage('scribe').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    const body = (error as ConflictException).getResponse() as Record<string, unknown>;
    expect(body.code).toBe('AGENT_IN_USE');
    expect(body.blockers).toEqual({
      assignments: [{ scope: PipelinePolicyScope.TENANT, scopeId: null, task: AgentTask.TEXT_GENERATION, selectorKey: null }],
      workflows: [{ slug: 'soap', versionNumber: 2 }],
    });
    expect(mockAgentRepository.update).not.toHaveBeenCalled();
    expect(mockWorkflowRepository.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ filters: expect.objectContaining({ tenantId: TENANT, status: WorkflowDefinitionStatus.PUBLISHED }) }),
    );
  });
});

describe('AgentService.restoreLineage', () => {
  it('re-enables every archived version of the slug', async () => {
    const rows = [version(1, { resourceStatus: ResourceStatusType.ARCHIVED })];
    mockAgentRepository.findAll.mockResolvedValue(rows);

    const result = await makeService().restoreLineage('scribe');

    expect(result).toEqual({ slug: 'scribe', archived: false, versionCount: 1 });
    expect(rows[0].resourceStatus).toBe(ResourceStatusType.ENABLED);
    expect(mockAgentRepository.findAll).toHaveBeenCalledWith({ filters: { tenantId: TENANT, slug: 'scribe', resourceStatus: ResourceStatusType.ARCHIVED } });
    expect(mockEventEmitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceUpdated,
      expect.objectContaining({ data: expect.objectContaining({ action: 'restore', slug: 'scribe' }) }),
    );
  });

  it('404s when nothing archived exists for the slug in the caller tenant', async () => {
    mockAgentRepository.findAll.mockResolvedValue([version(1, { tenantId: OTHER, resourceStatus: ResourceStatusType.ARCHIVED })]);
    await expect(makeService().restoreLineage('scribe')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AgentService.listLineages({ archived: true })', () => {
  it('lists ARCHIVED lineages only, flagged archived', async () => {
    mockAgentRepository.findAll.mockResolvedValue([
      version(2, { resourceStatus: ResourceStatusType.ARCHIVED }),
      version(1, { resourceStatus: ResourceStatusType.ARCHIVED }),
      version(1, { slug: 'foreign', tenantId: OTHER, resourceStatus: ResourceStatusType.ARCHIVED }),
    ]);

    const page = await makeService().listLineages({ archived: true } as never);

    expect(page.count).toBe(1);
    expect(page.data[0]).toMatchObject({ slug: 'scribe', versionCount: 2, archived: true });
    expect(mockAgentRepository.findAll).toHaveBeenCalledWith({ filters: { tenantId: TENANT, resourceStatus: ResourceStatusType.ARCHIVED } });
  });

  it('pages 1-based like every other list route (page=1 is the first page)', async () => {
    mockAgentRepository.findAll.mockResolvedValue([version(1, { resourceStatus: ResourceStatusType.ARCHIVED })]);

    const first = await makeService().listLineages({ archived: true, page: 1, limit: 25 } as never);
    const second = await makeService().listLineages({ archived: true, page: 2, limit: 25 } as never);

    expect(first.data.map((l) => l.slug)).toEqual(['scribe']);
    expect(second.data).toEqual([]);
  });
});
