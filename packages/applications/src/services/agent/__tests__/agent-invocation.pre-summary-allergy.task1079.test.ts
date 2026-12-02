/**
 * TASK-1079 r15 (lane K2) — SAFETY on the business-plane pre-summary: ALaaS's "Before this visit"
 * panel is a pre-summary agent invoked per department through `invokeText`. Its output never says
 * "no known allergies" over a prior record the invocation was given that states one; a recorded
 * allergy the output never names is added. Only a pre-summary agent's output is touched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent } from '@arcaai/types';
import { AGENT_IO_DEFAULTS } from '@arcaai/workflow-contract';
import { AgentInvocationService } from '../agent-invocation.service';
import { isPreSummaryAgent, PRE_SUMMARY_AGENT_SLUGS, preSummaryRecordsFromInput } from '../pre-summary-agents';
import { admittingTextResolver } from '../../ai-model/__tests__/permissive-model-gate';

const TENANT = '50000000-0000-0000-0000-000000000001';
const post = vi.fn();
const httpService = { axiosRef: { post } } as never;
const configService = { get: vi.fn().mockReturnValue('http://text.test') } as never;
const enrichment = {
  applyTextRuntimeProfile: vi.fn().mockResolvedValue(undefined),
  applyTenantProviderOverrides: vi.fn().mockResolvedValue(undefined),
} as never;
const service = () => new AgentInvocationService(httpService, configService, enrichment, undefined, undefined, undefined, undefined, undefined, admittingTextResolver() as never);

const SYSTEM = 'Summarise the prior record for {{current_department}}. Records: {{formatted_previous_visits}}';
function agent(slug: string): ResolvedAgent {
  return {
    agentId: 'a1',
    agentVersionId: 'a1',
    slug,
    versionNumber: 1,
    task: 'TEXT_GENERATION',
    tenantId: TENANT,
    source: 'tenant',
    compiledConfig: {
      task: 'TEXT_GENERATION',
      service: 'llm',
      model: { id: 'm1', slug: 'gemma', provider: 'lm-studio', taskType: 'TEXT_GENERATION', wireModelId: 'gemma-wire' },
      fallbacks: [],
      instruction: { systemPrompt: SYSTEM },
      resolvedPrompt: { source: 'inline', content: SYSTEM },
      parameters: {},
      inputSchema: AGENT_IO_DEFAULTS.TEXT_GENERATION.inputSchema,
      outputSchema: { type: 'object' },
      tools: [],
    },
    models: [],
  } as unknown as ResolvedAgent;
}

const NKA = '## Allergies\n- No known allergies documented\n\n## Active problems\n- Fever.';
const RECORD = '2025-11-14 (General Medicine): Fever for two days. Allergy: penicillin (rash). Paracetamol given.';
const context = (records: string) => ({ current_department: 'Dermatology', formatted_previous_visits: records });

beforeEach(() => {
  vi.clearAllMocks();
  post.mockResolvedValue({ data: { content: NKA, provider: 'lm-studio', model: 'gemma-wire' } });
});

describe('AgentInvocationService — pre-summary recorded allergies (TASK-1079 r15 K2)', () => {
  it('replaces "no known allergies" with the allergy the invocation`s previous-visits variable records', async () => {
    const result = await service().invokeText(
      agent('case-notes-pre-summary'),
      TENANT,
      { text: 'Summarise.', variables: context(RECORD) },
      'blocking',
    );
    expect(result.text).not.toMatch(/no known allergies/i);
    expect(result.text).toContain('Allergy: penicillin (rash)');
    expect(result.text).toContain('Fever.');
  });

  it('reads the record from `context` too (ALaaS sends both roots)', async () => {
    const result = await service().invokeText(
      agent('case-notes-pre-summary'),
      TENANT,
      { text: 'Summarise.', variables: context(RECORD), context: context(RECORD) },
      'blocking',
    );
    expect(result.text).toContain('Allergy: penicillin (rash)');
    const onlyContext = await service().invokeText(
      agent('case-notes-pre-summary'),
      TENANT,
      { text: 'Summarise.', variables: { current_department: 'Dermatology', formatted_previous_visits: '' }, context: context(RECORD) },
      'blocking',
    );
    expect(onlyContext.text).toContain('Allergy: penicillin (rash)');
  });

  it('adds a recorded allergy the output never names', async () => {
    post.mockResolvedValue({ data: { content: '## Active problems\n- Fever.' } });
    const result = await service().invokeText(
      agent('case-notes-pre-summary'),
      TENANT,
      { text: 'Summarise.', variables: context(RECORD) },
      'blocking',
    );
    expect(result.text).toMatch(/Recorded allergies \(prior record\): Allergy: penicillin \(rash\)/);
  });

  it('never touches another agent`s output', async () => {
    const result = await service().invokeText(
      agent('general-medicine-summarization'),
      TENANT,
      { text: 'Summarise.', variables: context(RECORD) },
      'blocking',
    );
    expect(result.text).toBe(NKA);
  });

  it('leaves the output alone when no record states an allergy', async () => {
    const result = await service().invokeText(
      agent('case-notes-pre-summary'),
      TENANT,
      { text: 'Summarise.', variables: context('2025-11-14: Fever. No known allergies.') },
      'blocking',
    );
    expect(result.text).toBe(NKA);
  });

  it('does not read the instruction turn (`message` / `text`) as a record', () => {
    expect(
      preSummaryRecordsFromInput({ message: 'Allergies: list them', text: 'Allergy: x', variables: { a: 'Allergy: sulfa' }, context: { b: 3 } }),
    ).toEqual([{ text: 'Allergy: sulfa' }]);
  });

  it('names the platform warm-start lineage key as a pre-summary agent', () => {
    expect(PRE_SUMMARY_AGENT_SLUGS).toContain('case-notes-pre-summary');
    expect(isPreSummaryAgent('case-notes-pre-summary')).toBe(true);
    expect(isPreSummaryAgent('casenote-finalization')).toBe(false);
  });
});
