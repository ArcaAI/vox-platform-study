/**
 * TASK-1150 — a candidate carries the context window its model row DECLARES, so the note-plan lane
 * can tell whether a plan sized for another model fits it. Optional: undeclared is omitted, never
 * guessed, and the harness then treats it as unknown (fail safe).
 */
import { describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { toTextCandidate } from '../text-generation-spec';

// The builder is pure and reads one constant; this keeps the test off the built domain package.
vi.mock('@arcaai/domains', () => ({ SYSTEM_TENANT_ID: '00000000-0000-0000-0000-000000000000' }));

const agent = {
  slug: 'note-writer',
  agentVersionId: 'ver-1',
  versionNumber: 1,
  tenantId: 'tenant-aaa',
  source: 'tenant',
  models: [],
  compiledConfig: { task: 'TEXT_GENERATION', service: 'llm', parameters: {} },
} as unknown as ResolvedAgent;

function model(metaData: unknown): ResolvedAgentModel {
  return { role: 'fallback', slug: 'gpt-4o', provider: 'openai', wireModelId: 'gpt-4o', tenantId: 'tenant-aaa', metaData } as unknown as ResolvedAgentModel;
}

const build = (metaData: unknown) => toTextCandidate(agent, model(metaData), 'tenant-default', { fundingTier: 'tenant' });

describe('toTextCandidate — contextLength', () => {
  it('carries `_metadata.capabilities.contextLength`', () => {
    expect(build({ capabilities: { contextLength: 65536 } })?.contextLength).toBe(65536);
  });

  it('reads the flat `_metadata.contextLength` of a row that predates the nesting', () => {
    expect(build({ contextLength: 16384 })?.contextLength).toBe(16384);
  });

  it.each([
    ['no metadata', null],
    ['no declaration', { capabilities: { structuredOutput: 'none' } }],
    ['a zero', { capabilities: { contextLength: 0 } }],
    ['a string', { capabilities: { contextLength: '65536' } }],
  ])('omits the key on %s', (_label, metaData) => {
    expect(build(metaData)).not.toHaveProperty('contextLength');
  });
});
