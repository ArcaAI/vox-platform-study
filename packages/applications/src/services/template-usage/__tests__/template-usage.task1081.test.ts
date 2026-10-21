/**
 * TASK-1081 — "where is this template used".
 *
 * Pins the three things that make the answer trustworthy: it finds EVERY way a template can be
 * bound (single pin, composite fragment, department slot, workflow node/policy, document slug),
 * it never answers for another tenant (404-over-403), and `count` counts REFERRERS (lineages), not
 * version rows — an agent with four versions pinning a prompt is one thing that depends on it.
 */
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDefinitionStatus } from '@arcaai/domains';
import { TemplateUsageService } from '../template-usage.service';

const TENANT = '50000000-0000-0000-0000-000000000000';
const OTHER = '50000000-0000-0000-0000-000000000009';
const PROMPT_ID = '01900000-0000-7000-8000-000000000001';
const OTHER_PROMPT_ID = '01900000-0000-7000-8000-000000000002';

function makeService(
  options: {
    callerTenant?: string | undefined;
    prompt?: Record<string, unknown> | null;
    document?: Record<string, unknown> | null;
    agentRows?: Record<string, unknown>[];
    workflowRows?: Record<string, unknown>[];
    departments?: Record<string, unknown>[];
  } = {},
) {
  const callerTenant = 'callerTenant' in options ? options.callerTenant : TENANT;
  const prompt = options.prompt === undefined ? { id: PROMPT_ID, tenantId: TENANT, departmentId: null } : options.prompt;
  const document = options.document === undefined ? { id: 'doc-1', tenantId: TENANT, slug: 'soap-note', isDefault: false } : options.document;
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? callerTenant : undefined)) };
  const promptRepo = { findByIdOrNull: vi.fn(async () => prompt) };
  const documentRepo = { findByIdOrNull: vi.fn(async () => document) };
  const agentRepo = { findInstructionRowsForTenant: vi.fn(async () => options.agentRows ?? []) };
  const workflowRepo = { findGraphRowsForTenant: vi.fn(async () => options.workflowRows ?? []) };
  const departmentRepo = { findReferencingPromptTemplate: vi.fn(async () => options.departments ?? []) };
  const service = new TemplateUsageService(
    promptRepo as never,
    documentRepo as never,
    agentRepo as never,
    workflowRepo as never,
    departmentRepo as never,
    cls as never,
  );
  return { service, promptRepo, documentRepo, agentRepo, workflowRepo, departmentRepo };
}

const PUBLISHED = WorkflowDefinitionStatus.PUBLISHED;
const DRAFT = WorkflowDefinitionStatus.DRAFT;

describe('TemplateUsageService.promptTemplateUsage', () => {
  it('finds an agent that pins the template directly (single-template instruction)', async () => {
    const { service } = makeService({
      agentRows: [
        { slug: 'scribe', versionNumber: 2, status: PUBLISHED, instruction: { promptTemplateId: PROMPT_ID, promptVersionNumber: 3 } },
        { slug: 'other', versionNumber: 1, status: PUBLISHED, instruction: { promptTemplateId: OTHER_PROMPT_ID } },
        { slug: 'inline', versionNumber: 1, status: DRAFT, instruction: { systemPrompt: 'hello' } },
        { slug: 'no-instruction', versionNumber: 1, status: DRAFT, instruction: null },
      ],
    });

    const usage = await service.promptTemplateUsage(PROMPT_ID);

    expect(usage.agents).toEqual([{ slug: 'scribe', versionNumber: 2, status: PUBLISHED }]);
    expect(usage.count).toBe(1);
  });

  it('finds an agent that binds the template as a composite FRAGMENT', async () => {
    const { service } = makeService({
      agentRows: [
        {
          slug: 'composer',
          versionNumber: 1,
          status: DRAFT,
          instruction: {
            fragments: [
              { key: 'base', systemPrompt: 'inline base' },
              { key: 'revisit', promptTemplateId: PROMPT_ID, when: 'context.visit == "revisit"' },
            ],
          },
        },
      ],
    });

    const usage = await service.promptTemplateUsage(PROMPT_ID);

    expect(usage.agents).toEqual([{ slug: 'composer', versionNumber: 1, status: DRAFT }]);
  });

  it('finds a workflow that pins the template on a node, and on a nested policy', async () => {
    const { service } = makeService({
      workflowRows: [
        {
          id: 'wf-soap-3',
          slug: 'soap',
          versionNumber: 3,
          status: PUBLISHED,
          graph: { nodes: [{ id: 'n1', type: 'core.agent', config: { promptTemplateId: PROMPT_ID } }] },
        },
        {
          id: 'wf-guarded-1',
          slug: 'guarded',
          versionNumber: 1,
          status: DRAFT,
          graph: { nodes: [{ id: 'n1', type: 'core.action', config: { policies: [{ kind: 'grounding', promptTemplateId: PROMPT_ID }] } }] },
        },
        {
          id: 'wf-unrelated',
          slug: 'unrelated',
          versionNumber: 1,
          status: PUBLISHED,
          graph: { nodes: [{ id: 'n1', config: { promptTemplateId: OTHER_PROMPT_ID } }] },
        },
      ],
    });

    const usage = await service.promptTemplateUsage(PROMPT_ID);

    // Order is the repository's (slug asc, version desc); the service does not reshuffle it.
    expect(usage.workflows).toEqual([
      { id: 'wf-soap-3', slug: 'soap', versionNumber: 3 },
      { id: 'wf-guarded-1', slug: 'guarded', versionNumber: 1 },
    ]);
  });

  it('finds the departments whose prompt slots point at it, and says which slot', async () => {
    const { service, departmentRepo } = makeService({
      departments: [
        {
          id: 'd1',
          tenantId: TENANT,
          name: 'Cardiology',
          code: 'CARD',
          preSummaryPromptId: PROMPT_ID,
          newPatientPromptId: null,
          revisitPromptId: PROMPT_ID,
          dnaWritingStylePromptId: null,
        },
        {
          id: 'd2',
          tenantId: TENANT,
          name: null,
          code: 'RAD',
          preSummaryPromptId: null,
          newPatientPromptId: null,
          revisitPromptId: null,
          dnaWritingStylePromptId: PROMPT_ID,
        },
      ],
    });

    const usage = await service.promptTemplateUsage(PROMPT_ID);

    expect(departmentRepo.findReferencingPromptTemplate).toHaveBeenCalledWith(TENANT, PROMPT_ID, null);
    expect(usage.departments).toEqual([
      { id: 'd1', name: 'Cardiology', slots: ['preSummary', 'revisit'] },
      { id: 'd2', name: 'RAD', slots: ['dnaWritingStyle'] },
    ]);
  });

  it('counts the department a DEPARTMENT_DEFAULT template is the default for', async () => {
    const { service, departmentRepo } = makeService({
      prompt: { id: PROMPT_ID, tenantId: TENANT, departmentId: 'd9' },
      departments: [
        {
          id: 'd9',
          tenantId: TENANT,
          name: 'Oncology',
          code: 'ONC',
          preSummaryPromptId: null,
          newPatientPromptId: null,
          revisitPromptId: null,
          dnaWritingStylePromptId: null,
        },
      ],
    });

    const usage = await service.promptTemplateUsage(PROMPT_ID);

    expect(departmentRepo.findReferencingPromptTemplate).toHaveBeenCalledWith(TENANT, PROMPT_ID, 'd9');
    expect(usage.departments).toEqual([{ id: 'd9', name: 'Oncology', slots: ['default'] }]);
  });

  it('counts LINEAGES, not version rows: four versions of one agent are one referrer', async () => {
    const { service } = makeService({
      agentRows: [1, 2, 3, 4].map((versionNumber) => ({
        slug: 'scribe',
        versionNumber,
        status: PUBLISHED,
        instruction: { promptTemplateId: PROMPT_ID },
      })),
      workflowRows: [
        { id: 'wf-soap-1', slug: 'soap', versionNumber: 1, status: PUBLISHED, graph: { nodes: [{ config: { promptTemplateId: PROMPT_ID } }] } },
        { id: 'wf-soap-2', slug: 'soap', versionNumber: 2, status: DRAFT, graph: { nodes: [{ config: { promptTemplateId: PROMPT_ID } }] } },
      ],
      departments: [
        {
          id: 'd1',
          tenantId: TENANT,
          name: 'Cardiology',
          code: null,
          preSummaryPromptId: PROMPT_ID,
          newPatientPromptId: null,
          revisitPromptId: null,
          dnaWritingStylePromptId: null,
        },
      ],
    });

    const usage = await service.promptTemplateUsage(PROMPT_ID);

    expect(usage.agents).toHaveLength(4);
    expect(usage.workflows).toHaveLength(2);
    expect(usage.count).toBe(1 + 1 + 1);
  });

  it('is empty — but not an error — for a template nothing references', async () => {
    const { service } = makeService();

    expect(await service.promptTemplateUsage(PROMPT_ID)).toEqual({ count: 0, agents: [], workflows: [], departments: [] });
  });

  it('answers 404 for an unknown id', async () => {
    const { service, agentRepo } = makeService({ prompt: null });

    await expect(service.promptTemplateUsage(PROMPT_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(agentRepo.findInstructionRowsForTenant).not.toHaveBeenCalled();
  });

  it('answers 404 — not 403 — for a template owned by another tenant, before reading anything', async () => {
    const { service, agentRepo, workflowRepo, departmentRepo } = makeService({ prompt: { id: PROMPT_ID, tenantId: OTHER, departmentId: null } });

    await expect(service.promptTemplateUsage(PROMPT_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(agentRepo.findInstructionRowsForTenant).not.toHaveBeenCalled();
    expect(workflowRepo.findGraphRowsForTenant).not.toHaveBeenCalled();
    expect(departmentRepo.findReferencingPromptTemplate).not.toHaveBeenCalled();
  });

  it("reads each relation once, in the TEMPLATE's tenant (no N+1)", async () => {
    const { service, agentRepo, workflowRepo, departmentRepo } = makeService({
      agentRows: [1, 2, 3].map((n) => ({ slug: `a${n}`, versionNumber: 1, status: PUBLISHED, instruction: { promptTemplateId: PROMPT_ID } })),
    });

    await service.promptTemplateUsage(PROMPT_ID);

    expect(agentRepo.findInstructionRowsForTenant).toHaveBeenCalledTimes(1);
    expect(agentRepo.findInstructionRowsForTenant).toHaveBeenCalledWith(TENANT);
    expect(workflowRepo.findGraphRowsForTenant).toHaveBeenCalledTimes(1);
    expect(workflowRepo.findGraphRowsForTenant).toHaveBeenCalledWith(TENANT);
    expect(departmentRepo.findReferencingPromptTemplate).toHaveBeenCalledTimes(1);
  });

  it("with no caller tenant (a platform admin outside any tenant) reads the template's own tenant", async () => {
    const { service, agentRepo } = makeService({ callerTenant: undefined, prompt: { id: PROMPT_ID, tenantId: OTHER, departmentId: null } });

    await service.promptTemplateUsage(PROMPT_ID);

    expect(agentRepo.findInstructionRowsForTenant).toHaveBeenCalledWith(OTHER);
  });
});

describe('TemplateUsageService.documentTemplateUsage', () => {
  it('finds an agent that produces the document by slug, and a workflow that binds it by id or by slug', async () => {
    const { service } = makeService({
      agentRows: [
        {
          slug: 'scribe',
          versionNumber: 4,
          status: PUBLISHED,
          instruction: { promptTemplateId: PROMPT_ID, documentTemplate: { slug: 'soap-note' } },
        },
        { slug: 'other', versionNumber: 1, status: PUBLISHED, instruction: { documentTemplate: { slug: 'discharge' } } },
      ],
      workflowRows: [
        {
          id: 'wf-by-id',
          slug: 'by-id',
          versionNumber: 1,
          status: PUBLISHED,
          graph: { nodes: [{ config: { documentTemplateId: 'doc-1', documentVersionNumber: 2 } }] },
        },
        { id: 'wf-by-slug', slug: 'by-slug', versionNumber: 2, status: DRAFT, graph: { nodes: [{ config: { documentTemplateSlug: 'soap-note' } }] } },
        {
          id: 'wf-elsewhere',
          slug: 'elsewhere',
          versionNumber: 1,
          status: PUBLISHED,
          graph: { nodes: [{ config: { documentTemplateId: 'doc-2', documentTemplateSlug: 'discharge' } }] },
        },
      ],
    });

    const usage = await service.documentTemplateUsage('doc-1');

    expect(usage.agents).toEqual([{ slug: 'scribe', versionNumber: 4, status: PUBLISHED }]);
    expect(usage.workflows).toEqual([
      { id: 'wf-by-id', slug: 'by-id', versionNumber: 1 },
      { id: 'wf-by-slug', slug: 'by-slug', versionNumber: 2 },
    ]);
    expect(usage.count).toBe(3);
  });

  it('reports the tenant default, and counts it as a referrer', async () => {
    const { service } = makeService({ document: { id: 'doc-1', tenantId: TENANT, slug: 'soap-note', isDefault: true } });

    expect(await service.documentTemplateUsage('doc-1')).toEqual({ count: 1, isTenantDefault: true, agents: [], workflows: [] });
  });

  it('is empty for an unreferenced, non-default template', async () => {
    const { service } = makeService();

    expect(await service.documentTemplateUsage('doc-1')).toEqual({ count: 0, isTenantDefault: false, agents: [], workflows: [] });
  });

  it("answers 404 for an unknown id and for another tenant's template, reading nothing", async () => {
    const unknown = makeService({ document: null });
    await expect(unknown.service.documentTemplateUsage('doc-1')).rejects.toBeInstanceOf(NotFoundException);

    const foreign = makeService({ document: { id: 'doc-1', tenantId: OTHER, slug: 'soap-note', isDefault: true } });
    await expect(foreign.service.documentTemplateUsage('doc-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(foreign.agentRepo.findInstructionRowsForTenant).not.toHaveBeenCalled();
    expect(foreign.workflowRepo.findGraphRowsForTenant).not.toHaveBeenCalled();
  });
});
