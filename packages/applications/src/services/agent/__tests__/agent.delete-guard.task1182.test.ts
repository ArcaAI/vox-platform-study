/**
 * TASK-1182 AC-2 — an agent VERSION a workflow still pins cannot be deleted.
 *
 * A pinned version keeps running (OD-21), so deleting it breaks every workflow that pins it at run
 * time, in front of a clinician. The guard refuses with 409 `AGENT_VERSION_IN_USE` and lists the
 * pinning workflow versions: PUBLISHED and DEPRECATED both count, because rollback can re-activate
 * either (P-2). Existence is resolved first, so a foreign id stays the house 404.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { AgentTask, ResourceStatusType, WorkflowDefinitionStatus } from '@arcaai/domains';
import { AgentService } from '../agent.service';

const TENANT = '50000000-0000-0000-0000-000000000000';
const OTHER = '51000000-0000-0000-0000-000000000000';

const clsStore: Record<string, unknown> = { tenantId: TENANT, user: { id: 'user-1', roles: [] } };
const mockClsService = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn(), run: vi.fn() };
const mockEventEmitter = { emit: vi.fn() };
const mockAgentRepository = { findByIdVisible: vi.fn(), softDelete: vi.fn(async (id: string) => ({ ...row(2), id })) };
const mockWorkflowRepository = { findAll: vi.fn(async (_q: unknown) => [] as unknown[]) };

function row(versionNumber: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `a-v${versionNumber}`,
    tenantId: TENANT,
    slug: 'scribe',
    name: 'Scribe',
    task: AgentTask.TEXT_GENERATION,
    versionNumber,
    status: WorkflowDefinitionStatus.DEPRECATED,
    isActive: false,
    resourceStatus: ResourceStatusType.ENABLED,
    tags: [],
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    publishedAt: null,
    deprecatedAt: null,
    ...overrides,
  };
}

function workflow(slug: string, status: WorkflowDefinitionStatus, pin: number | undefined) {
  return {
    tenantId: TENANT,
    slug,
    versionNumber: 4,
    status,
    isActive: status === WorkflowDefinitionStatus.PUBLISHED,
    compiledConfig: {
      stages: [{ nodes: [{ type: 'core.agent', config: { agentRef: { slug: 'scribe', ...(pin ? { versionNumber: pin } : {}) } } }] }],
    },
  };
}

function makeService() {
  const u = undefined as never;
  return new AgentService(
    mockAgentRepository as never,
    { findByAgentId: vi.fn(async () => []) } as never,
    { findByTaskTypeSharedRead: vi.fn(async () => []), findById: vi.fn(async () => null) } as never,
    mockEventEmitter as never,
    mockClsService as never,
    {} as never,
    u,
    u,
    u,
    u,
    u,
    u,
    u,
    u,
    u,
    u,
    mockWorkflowRepository as never,
  );
}

/** The workflow rows `findAll` answers for one status filter. */
function workflowsByStatus(rows: ReturnType<typeof workflow>[]) {
  mockWorkflowRepository.findAll.mockImplementation(async (query: unknown) => {
    const status = (query as { filters?: { status?: string } }).filters?.status;
    return rows.filter((r) => r.status === status);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  clsStore.tenantId = TENANT;
  mockAgentRepository.findByIdVisible.mockResolvedValue(row(2));
  workflowsByStatus([]);
});

describe('AgentService.deleteById — the pinned-version guard (TASK-1182 AC-2)', () => {
  it.each([
    ['a PUBLISHED workflow', WorkflowDefinitionStatus.PUBLISHED],
    ['a DEPRECATED workflow (rollback can re-activate it)', WorkflowDefinitionStatus.DEPRECATED],
  ])('refuses 409 AGENT_VERSION_IN_USE when %s pins the version, listing it', async (_label, status) => {
    workflowsByStatus([workflow('gastro', status, 2), workflow('rheum', status, 5)]);
    const error = await makeService()
      .deleteById('a-v2')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'AGENT_VERSION_IN_USE',
      workflows: [{ slug: 'gastro', versionNumber: 4 }],
    });
    expect(mockAgentRepository.softDelete).not.toHaveBeenCalled();
  });

  it('still deletes a version nothing pins (an unpinned reference follows the active version)', async () => {
    workflowsByStatus([workflow('gastro', WorkflowDefinitionStatus.PUBLISHED, undefined), workflow('rheum', WorkflowDefinitionStatus.PUBLISHED, 3)]);
    await makeService().deleteById('a-v2');
    expect(mockAgentRepository.softDelete).toHaveBeenCalledWith('a-v2', 'user-1');
  });

  it('a foreign id is the house 404 before any guard runs (existence first)', async () => {
    mockAgentRepository.findByIdVisible.mockResolvedValue(row(2, { tenantId: OTHER }));
    await expect(makeService().deleteById('a-v2')).rejects.toBeInstanceOf(NotFoundException);
    expect(mockWorkflowRepository.findAll).not.toHaveBeenCalled();
  });
});
