/**
 * TASK-1107 F6 (post-merge trace) — the SUMMARY chain without a department, on the REAL ArcaAI
 * graph shape.
 *
 * Opening tier 1a to the tenant-default assignment was not enough: every ArcaAI node is a
 * `core.agent` + `agentRef`, the finalize node runs the generic `casenote-finalization`, and the
 * department prompt lives on the per-turn summary AGENT. So `resolveNodePrompt('text.finalize')`
 * matched nothing and a consultation with no department still got Catch-All SOAP (traced
 * 2026-10-30). With a department, tier 1b's prompt column served it — so the agent-node source is
 * consulted ONLY when there is no department, and the department path stays byte-identical.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PromptResolutionService } from '../prompt-resolution.service';

const TENANT = 'tenant-1107-sum';
const DEPT = 'dept-1107-sum';
const NEW_TEMPLATE = '71000000-0000-0000-0001-000000000012';
const REVISIT_TEMPLATE = '71000000-0000-0000-0001-000000000013';
const DEPT_COLUMN_TEMPLATE = '71000000-0000-0000-0001-0000000000aa';

const mockDepartmentRepository = { findById: vi.fn() };
const provisionedClone = async (_tenantId: string, sourceTemplateId: string) => ({ id: sourceTemplateId });
const mockPromptTemplateRepository = { findById: vi.fn(), findAll: vi.fn(), findByTenantAndSourceTemplateId: vi.fn(provisionedClone) };
const mockPromptVersionRepository = { findByVersionNumber: vi.fn(), findLatestVersion: vi.fn() };
const mockWorkflowAssignments = { resolve: vi.fn() };
const mockWorkflowDefinitionRepository = { findPublishedBySlug: vi.fn() };
const mockAgentRepository = { findPublishedActiveBySlug: vi.fn() };

const PER_TURN = { lane: 'realtime', cadence: 'perTurn' };
const genGraph = {
  version: 1,
  nodes: [
    { id: 'n_trigger', type: 'core.trigger', config: {} },
    { id: 'n_asr', type: 'core.agent', config: { agentRef: { slug: 'realtime-transcription' }, execution: PER_TURN } },
    { id: 'n_summary_new', type: 'core.agent', config: { agentRef: { slug: 'arcaai-gen-summary-new-visit' }, execution: PER_TURN } },
    { id: 'n_summary_revisit', type: 'core.agent', config: { agentRef: { slug: 'arcaai-gen-summary-revisit' }, execution: PER_TURN } },
    { id: 'n_finalize', type: 'core.agent', config: { agentRef: { slug: 'casenote-finalization' }, execution: { lane: 'durable', cadence: 'onEnd' } } },
  ],
  edges: [],
};

const agents: Record<string, unknown> = {
  'realtime-transcription': { id: 'agent-asr', slug: 'realtime-transcription', versionNumber: 1, task: 'SPEECH_TO_TEXT', instruction: null },
  'arcaai-gen-summary-new-visit': {
    id: 'agent-gen-new',
    slug: 'arcaai-gen-summary-new-visit',
    versionNumber: 1,
    task: 'TEXT_GENERATION',
    instruction: { promptTemplateId: NEW_TEMPLATE, promptVersionNumber: 1 },
  },
  'arcaai-gen-summary-revisit': {
    id: 'agent-gen-revisit',
    slug: 'arcaai-gen-summary-revisit',
    versionNumber: 1,
    task: 'TEXT_GENERATION',
    instruction: { promptTemplateId: REVISIT_TEMPLATE, promptVersionNumber: 1 },
  },
  // The generic finalizer binds no department template.
  'casenote-finalization': { id: 'agent-fin', slug: 'casenote-finalization', versionNumber: 1, task: 'TEXT_GENERATION', instruction: null },
};

function buildService(): PromptResolutionService {
  return new PromptResolutionService(
    mockDepartmentRepository as never,
    mockPromptTemplateRepository as never,
    mockPromptVersionRepository as never,
    mockWorkflowAssignments as never,
    mockWorkflowDefinitionRepository as never,
    undefined, // visitTypes
    undefined, // agentAssignments
    mockAgentRepository as never,
  );
}

describe('TASK-1107 F6 — summary chain, no department, ArcaAI agent-node graph', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDepartmentRepository.findById.mockResolvedValue(null);
    mockPromptTemplateRepository.findById.mockImplementation(async (id: string) => ({
      id,
      status: 'APPROVED',
      approvedVersionNumber: 1,
      currentVersionNumber: 1,
      content: `mutable-${id}`,
    }));
    mockPromptVersionRepository.findByVersionNumber.mockImplementation(async (id: string, n: number) => ({ versionNumber: n, content: `v${n} body of ${id}` }));
    mockPromptVersionRepository.findLatestVersion.mockResolvedValue(null);
    mockWorkflowAssignments.resolve.mockResolvedValue({ workflowDefinitionSlug: 'arcaai-gen-consultation', source: 'tenant' });
    mockWorkflowDefinitionRepository.findPublishedBySlug.mockResolvedValue({ id: 'wf-gen', slug: 'arcaai-gen-consultation', paletteKey: 'core', graph: genGraph });
    mockAgentRepository.findPublishedActiveBySlug.mockImplementation(async (_t: string, slug: string) => agents[slug] ?? null);
  });

  it('no department, new patient -> the tenant-default workflow summary agent`s template, not Catch-All', async () => {
    const resolved = await buildService().resolve({ tenantId: TENANT, promptType: 'new-patient' });

    expect(resolved.resolvedFrom).toBe('agent');
    expect(resolved.promptId).toBe(NEW_TEMPLATE);
    expect(resolved.content).toBe(`v1 body of ${NEW_TEMPLATE}`);
    for (const call of mockAgentRepository.findPublishedActiveBySlug.mock.calls) expect(call[0]).toBe(TENANT);
  });

  it('department set -> the department prompt column still serves it (agent-node source not consulted)', async () => {
    mockDepartmentRepository.findById.mockResolvedValue({
      id: DEPT,
      tenantId: TENANT,
      defaultSummaryTemplate: null,
      promptConfig: null,
      newPatientPromptId: DEPT_COLUMN_TEMPLATE,
      revisitPromptId: null,
    });
    const resolved = await buildService().resolve({ tenantId: TENANT, departmentId: DEPT, promptType: 'new-patient' });

    expect(resolved.resolvedFrom).toBe('department');
    expect(resolved.promptId).toBe(DEPT_COLUMN_TEMPLATE);
  });
});
