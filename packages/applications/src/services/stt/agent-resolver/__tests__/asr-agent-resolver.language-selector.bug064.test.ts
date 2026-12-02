/**
 * BUG-064 OD-2 — the requested spoken language is a SELECTOR on the tier-3 assignment cascade.
 *
 * Reverses TASK-1002 OD-3 = 3a ("no selector tags") under the orchestrator's owner-delegated
 * decision of 2026-10-31: an English selection must reach the seeded English agent
 * (`realtime-transcription-en`) instead of the Malayalam/English code-switch fine-tune. The tag is
 * `language:<mode>`; TASK-884's within-tier ordering already puts a tagged row first and the
 * untagged row last, so a tenant with no `language:*` row resolves exactly what it did before.
 *
 * Two layers: the resolver ADDS the tag (and only for a concrete requested mode, only on the
 * cascade), and the real `AgentAssignmentService` shows what a tag does to resolution.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AgentTask, PipelinePolicyScope, SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { ResolvedAgent } from '@arcaai/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentAssignmentService } from '../../../agent-assignment/agent-assignment.service';
import { AsrAgentResolverService } from '../asr-agent-resolver.service';
import { permissiveAvailabilityFor } from '../../../ai-model/__tests__/permissive-model-gate';

const FIXTURE_PATH = resolve(__dirname, '../../../../../../../tests/contracts/resolved-asr-spec.fixture.json');
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')) as Record<string, { input: { agent: ResolvedAgent } }>;
const asrAgent = fixture.platformDefault.input.agent;

const TENANT = '50000000-0000-0000-0000-000000000001';

const agents = { resolve: vi.fn() };
const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn() };
const makeResolver = () => new AsrAgentResolverService(agents as never, credentials as never);

beforeEach(() => {
  vi.clearAllMocks();
  credentials.resolve.mockResolvedValue(null);
  agents.resolve.mockResolvedValue({ ...asrAgent, source: 'tenant' });
});

describe('BUG-064 OD-2 — the resolver tags the cascade with the requested language', () => {
  it.each([
    ['en', ['language:en']],
    ['ml', ['language:ml']],
    ['ml-en', ['language:ml-en']],
    ['en-US', ['language:en']],
  ])('requested %s → selectorTags %j', async (languageMode, tags) => {
    await makeResolver().resolve({ tenantId: TENANT, languageMode });
    expect(agents.resolve).toHaveBeenCalledWith({
      tenantId: TENANT,
      task: AgentTask.SPEECH_TO_TEXT,
      agentSlug: null,
      departmentId: null,
      primaryBinding: 'mark',
      selectorTags: tags,
    });
  });

  it.each([[undefined], [null], ['auto'], ['klingon']])('requested %s → no tag: the call is byte-identical to before', async (languageMode) => {
    await makeResolver().resolve({ tenantId: TENANT, languageMode });
    expect(agents.resolve).toHaveBeenCalledWith({
      tenantId: TENANT,
      task: AgentTask.SPEECH_TO_TEXT,
      agentSlug: null,
      departmentId: null,
      primaryBinding: 'mark',
    });
  });

  it('an explicit agentSlug still wins and carries no tag', async () => {
    agents.resolve.mockResolvedValue({ ...asrAgent, source: 'explicit' });
    await makeResolver().resolve({ tenantId: TENANT, agentSlug: 'realtime-transcription', languageMode: 'en' });
    expect(agents.resolve).toHaveBeenCalledWith({
      tenantId: TENANT,
      task: AgentTask.SPEECH_TO_TEXT,
      agentSlug: 'realtime-transcription',
      departmentId: null,
      primaryBinding: 'mark',
    });
  });
});

// ---------------------------------------------------------------------------------------------
// What the tag does — the real cascade over the seeded shape.
// ---------------------------------------------------------------------------------------------

const assignmentRepository = { findAllForScope: vi.fn() };
const agentRepository = { findPublishedActiveBySlug: vi.fn() };
const cls = { get: vi.fn(() => undefined), set: vi.fn() };
const makeAssignments = () =>
  new AgentAssignmentService(
    assignmentRepository as never,
    {} as never,
    agentRepository as never,
    {} as never,
    {} as never,
    { emit: vi.fn() } as never,
    cls as never,
  );

function tierRows(rows: Record<string, Array<{ agentSlug: string; selectorKey: string }>>) {
  assignmentRepository.findAllForScope.mockImplementation(async (tenantId: string, scope: string) => rows[`${tenantId}|${scope}`] ?? []);
}

/** The seeded tenant tier: the untagged code-switch default plus the BUG-064 English row. */
const SEEDED_TENANT_TIER = [
  { agentSlug: 'realtime-transcription', selectorKey: '' },
  { agentSlug: 'realtime-transcription-en', selectorKey: 'language:en' },
];

describe('BUG-064 OD-2 — a language tag over the assignment cascade', () => {
  beforeEach(() => {
    agentRepository.findPublishedActiveBySlug.mockImplementation(async (_t: string, slug: string) => ({ slug, task: AgentTask.SPEECH_TO_TEXT }));
  });

  it('English with a tagged row resolves the English agent', async () => {
    tierRows({ [`${TENANT}|${PipelinePolicyScope.TENANT}`]: SEEDED_TENANT_TIER });
    expect(await makeAssignments().resolve(TENANT, AgentTask.SPEECH_TO_TEXT, null, ['language:en'])).toEqual({
      agentSlug: 'realtime-transcription-en',
      source: 'tenant',
      selector: ['language:en'],
    });
  });

  it('English with NO tagged row resolves the untagged default (a tenant that never opted in sees no change)', async () => {
    tierRows({ [`${TENANT}|${PipelinePolicyScope.TENANT}`]: [{ agentSlug: 'realtime-transcription', selectorKey: '' }] });
    expect((await makeAssignments().resolve(TENANT, AgentTask.SPEECH_TO_TEXT, null, ['language:en'])).agentSlug).toBe('realtime-transcription');
  });

  it.each([['language:ml'], ['language:ml-en']])('%s is unchanged: the code-switch default', async (tag) => {
    tierRows({ [`${TENANT}|${PipelinePolicyScope.TENANT}`]: SEEDED_TENANT_TIER });
    expect((await makeAssignments().resolve(TENANT, AgentTask.SPEECH_TO_TEXT, null, [tag])).agentSlug).toBe('realtime-transcription');
  });

  it('a retired English agent falls back to the untagged default rather than failing', async () => {
    tierRows({ [`${TENANT}|${PipelinePolicyScope.TENANT}`]: SEEDED_TENANT_TIER });
    agentRepository.findPublishedActiveBySlug.mockImplementation(async (_t: string, slug: string) =>
      slug === 'realtime-transcription-en' ? null : { slug, task: AgentTask.SPEECH_TO_TEXT },
    );
    expect((await makeAssignments().resolve(TENANT, AgentTask.SPEECH_TO_TEXT, null, ['language:en'])).agentSlug).toBe('realtime-transcription');
  });

  it('tier order is kept: a department opinion beats a tenant tag, and SYSTEM is never read', async () => {
    tierRows({
      [`${TENANT}|${PipelinePolicyScope.DEPARTMENT}`]: [{ agentSlug: 'dept-asr', selectorKey: '' }],
      [`${TENANT}|${PipelinePolicyScope.TENANT}`]: SEEDED_TENANT_TIER,
      [`${SYSTEM_TENANT_ID}|${PipelinePolicyScope.TENANT}`]: SEEDED_TENANT_TIER,
    });
    expect((await makeAssignments().resolve(TENANT, AgentTask.SPEECH_TO_TEXT, 'dept-1', ['language:en'])).agentSlug).toBe('dept-asr');
    expect(assignmentRepository.findAllForScope.mock.calls.every(([tenantId]) => tenantId === TENANT)).toBe(true);
  });
});
