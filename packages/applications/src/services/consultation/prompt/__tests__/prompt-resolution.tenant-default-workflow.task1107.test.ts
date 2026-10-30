/**
 * TASK-1107 F6 — a consultation with NO department still follows the tenant's own governing
 * workflow. `WorkflowAssignmentService.resolve` walks department -> tenant default, so with a
 * null department it answers the tenant-default assignment; the prompt tiers used to be gated
 * on a department being present and served the tenant clone of Catch-All SOAP instead, while the
 * expected-note document template (`departmentId ?? null`) followed the workflow.
 *
 * Content rule (00-project-context): only the tenant's OWN assignment is read — this suite pins
 * that every workflow read is made with the request tenant, never SYSTEM.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PromptResolutionService, SYSTEM_DEFAULTS } from '../prompt-resolution.service';

const mockDepartmentRepository = { findById: vi.fn() };
const provisionedClone = async (_tenantId: string, sourceTemplateId: string) => ({ id: sourceTemplateId });
const mockPromptTemplateRepository = { findById: vi.fn(), findAll: vi.fn(), findByTenantAndSourceTemplateId: vi.fn(provisionedClone) };
const mockPromptVersionRepository = { findByVersionNumber: vi.fn(), findLatestVersion: vi.fn() };
const mockWorkflowAssignments = { resolve: vi.fn() };
const mockWorkflowDefinitionRepository = { findPublishedBySlug: vi.fn() };

const TENANT = 'tenant-1107-001';
const DEPT = 'dept-1107-001';
const LIVE_TEMPLATE = '71000000-0000-0000-0011-000000000001';
const FINALIZE_TEMPLATE = '71000000-0000-0000-0011-000000000002';
const SYSTEM_TENANT = '00000000-0000-0000-0000-000000000000';

function buildService(): PromptResolutionService {
  return new PromptResolutionService(
    mockDepartmentRepository as never,
    mockPromptTemplateRepository as never,
    mockPromptVersionRepository as never,
    mockWorkflowAssignments as never,
    mockWorkflowDefinitionRepository as never,
  );
}

function approvedTemplate(id: string, approvedVersionNumber = 1) {
  return { id, status: 'APPROVED', approvedVersionNumber, currentVersionNumber: approvedVersionNumber, content: `mutable-${id}` };
}

const tenantDefaultDefinition = {
  id: 'wfdef-1',
  slug: 'arcaai-gen-consultation',
  paletteKey: 'core',
  graph: {
    version: 1,
    edges: [],
    nodes: [
      { id: 'note_writer', type: 'core.agent', config: { taskKey: 'text.finalize', promptTemplateId: FINALIZE_TEMPLATE } },
      { id: 'running_note', type: 'core.agent', config: { taskKey: 'text.live', promptTemplateId: LIVE_TEMPLATE } },
    ],
  },
};

describe('TASK-1107 F6 — tenant-default workflow without a department', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDepartmentRepository.findById.mockResolvedValue(null);
    mockPromptTemplateRepository.findById.mockImplementation(async (id: string) => approvedTemplate(id));
    mockPromptVersionRepository.findByVersionNumber.mockImplementation(async (id: string) => ({ versionNumber: 1, content: `snapshot-of-${id}` }));
    mockPromptVersionRepository.findLatestVersion.mockResolvedValue(null);
    mockWorkflowAssignments.resolve.mockResolvedValue({ workflowDefinitionSlug: null, source: 'platform-default' });
    mockWorkflowDefinitionRepository.findPublishedBySlug.mockResolvedValue(null);
  });

  function assignTenantDefault() {
    mockWorkflowAssignments.resolve.mockResolvedValue({ workflowDefinitionSlug: tenantDefaultDefinition.slug, source: 'tenant' });
    mockWorkflowDefinitionRepository.findPublishedBySlug.mockResolvedValue(tenantDefaultDefinition);
  }

  describe('SUMMARY chain', () => {
    it('no department + tenant-default assignment -> the workflow finalize node prompt (tier agent)', async () => {
      assignTenantDefault();
      const result = await buildService().resolve({ tenantId: TENANT, promptType: 'new-patient' });

      expect(result.resolvedFrom).toBe('agent');
      expect(result.promptId).toBe(FINALIZE_TEMPLATE);
      expect(result.resolvedAgentId).toBe('note_writer');
      expect(mockWorkflowAssignments.resolve).toHaveBeenCalledWith(TENANT, 'core', null);
      // Own tenant only — never SYSTEM content.
      for (const call of mockWorkflowAssignments.resolve.mock.calls) expect(call[0]).not.toBe(SYSTEM_TENANT);
      for (const call of mockWorkflowDefinitionRepository.findPublishedBySlug.mock.calls) expect(call[0]).toBe(TENANT);
    });

    it('no department + no assignment -> the Catch-All tenant clone (tier default)', async () => {
      const result = await buildService().resolve({ tenantId: TENANT, promptType: 'new-patient' });

      expect(result.resolvedFrom).toBe('default');
      expect(result.promptId).toBe(SYSTEM_DEFAULTS.promptId);
      expect(result.resolvedAgentId).toBeUndefined();
    });

    it('department set -> still resolved with the department id (unchanged)', async () => {
      mockDepartmentRepository.findById.mockResolvedValue({ id: DEPT, tenantId: TENANT, defaultSummaryTemplate: null, promptConfig: null });
      assignTenantDefault();
      const result = await buildService().resolve({ tenantId: TENANT, departmentId: DEPT, promptType: 'new-patient' });

      expect(result.resolvedFrom).toBe('agent');
      expect(mockWorkflowAssignments.resolve).toHaveBeenCalledWith(TENANT, 'core', DEPT);
    });
  });

  describe('LIVE chain', () => {
    it('no department + tenant-default assignment -> the workflow live node prompt (tier agent)', async () => {
      assignTenantDefault();
      const result = await buildService().resolve({ tenantId: TENANT, promptType: 'live' });

      expect(result.resolvedFrom).toBe('agent');
      expect(result.promptId).toBe(LIVE_TEMPLATE);
      expect(result.resolvedAgentId).toBe('running_note');
      expect(mockWorkflowAssignments.resolve).toHaveBeenCalledWith(TENANT, 'core', null);
    });

    it('no department + no assignment -> the tenant live default', async () => {
      const result = await buildService().resolve({ tenantId: TENANT, promptType: 'live' });

      expect(result.resolvedFrom).toBe('default');
      expect(result.promptId).toBe(SYSTEM_DEFAULTS.livePromptId);
    });
  });
});
