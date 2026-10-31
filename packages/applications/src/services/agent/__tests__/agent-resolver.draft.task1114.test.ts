/**
 * TASK-1114 OD-9 — `AgentResolverService.resolveDraft`: a DRAFT row compiled in memory resolves to
 * the same `ResolvedAgent` a published row does (model materialisation, credential rule), and
 * nothing is read by slug — so a published version of the lineage is never what a draft test runs.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentTask, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AgentResolverService } from '../agent-resolver.service';

const TENANT = '50000000-0000-0000-0000-000000000000';
const agentRepository = { findPublishedActiveBySlug: vi.fn() };
const fallbackRepository = { findByAgentId: vi.fn(async () => []) };
const aiModelRepository = { findById: vi.fn(), findBySlug: vi.fn() };
const assignments = { resolve: vi.fn() };
const providerConnections = { resolveTenantCloudOverrides: vi.fn(async () => ({ overrides: {} })) };

const model = (over: Record<string, unknown>) => ({
  id: 'm1',
  tenantId: SYSTEM_TENANT_ID,
  slug: 'lms-gemma-4-e2b-it-qat',
  sourceUri: 'hf:google/gemma',
  sourceRevision: null,
  localPath: null,
  checksum: null,
  format: 'GGUF',
  computeType: null,
  provider: 'lm-studio',
  ...over,
});
const published = (over: Record<string, unknown> = {}) => ({
  id: 'agent-1',
  tenantId: TENANT,
  slug: 'clinic-summarizer',
  versionNumber: 3,
  task: AgentTask.TEXT_GENERATION,
  compiledConfig: {
    task: 'TEXT_GENERATION',
    service: 'llm',
    model: { id: 'm1', slug: 'lms-gemma-4-e2b-it-qat', provider: 'lm-studio', taskType: 'TEXT_GENERATION' },
    fallbacks: [],
    instruction: null,
    resolvedPrompt: null,
    parameters: {},
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    tools: [],
  },
  ...over,
});

function make() {
  return new AgentResolverService(
    agentRepository as never,
    fallbackRepository as never,
    aiModelRepository as never,
    assignments as never,
    providerConnections as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  aiModelRepository.findById.mockResolvedValue(model({}));
});

describe('AgentResolverService.resolveDraft (TASK-1114)', () => {
  it('resolves the given draft row and its in-memory compiled config, never the published lineage', async () => {
    const row = published({ id: 'draft-9', versionNumber: 4, tags: ['capability:pre-summary'] });
    const resolved = await make().resolveDraft(row as never, row.compiledConfig as never, TENANT);

    expect(resolved).toMatchObject({
      agentId: 'draft-9',
      agentVersionId: 'draft-9',
      slug: 'clinic-summarizer',
      versionNumber: 4,
      source: 'explicit',
      capabilities: ['pre-summary'],
      compiledConfig: row.compiledConfig,
    });
    expect(resolved.models[0]).toMatchObject({ role: 'primary', slug: 'lms-gemma-4-e2b-it-qat' });
    expect(agentRepository.findPublishedActiveBySlug).not.toHaveBeenCalled();
    expect(assignments.resolve).not.toHaveBeenCalled();
  });
});
