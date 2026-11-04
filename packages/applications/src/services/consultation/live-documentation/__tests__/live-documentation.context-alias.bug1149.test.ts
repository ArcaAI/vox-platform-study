/**
 * BUG-1149 — the realtime lane's `context` root must carry the clinical keys, as the durable lane's does.
 *
 * ## The defect
 *
 * Cluster e2e, 2026-11-04: `prompt_variable_unresolved: context.current_department, context.safe_age,
 * context.safe_dob, context.safe_gender, context.safe_vitals, context.visit_type` on every flush. The
 * report tied it to encounter 2 of a same-day revisit. The gateway log does not: over the same 24 h
 * `n_summary_new` degraded identically on new visits (`uat-orth-summary-new-visit`,
 * `uat-heme-summary-new-visit`, `uat-gen-summary-new-visit`), so nothing here is specific to a revisit
 * or to a second session. Every UAT summary agent, every flush, on either branch.
 *
 * The UAT prompts read `{{context.safe_age}}`. The realtime lane published `{ trigger: { context } }`,
 * and an agent that pins no schema gets no single-kind unwrap, so its `context` root was
 * `{ context: {...} }` and `context.safe_age` was absent. The durable lane publishes the same keys both
 * flat and nested (`payload_refs.publish_trigger`), which is why the same prompt renders there.
 *
 * These tests run the REAL seeded prompts, variable declarations and agent bindings of the ORTH agents
 * named in the log, so they prove the rendered bytes rather than a fixture written to fit the fix.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ARCAAI_UAT_AGENTS } from '../../../../../../database/src/prisma/db_main/seed/30-arcaai-uat-agents.generated';
import { ARCAAI_UAT_PROMPT_TEMPLATES } from '../../../../../../database/src/prisma/db_main/seed/30-arcaai-uat-content.generated';
import type { ResolvedTextCandidate, ResolvedTextGenerationSpec } from '../../../agent/text-generation-spec';
import type { ResolvedWorkflowAssignment } from '../../../workflow-assignment/IWorkflowAssignmentService';
import { CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY } from '../../consultation-gates.constants';
import { CONSULTATION_VISIT_TYPE_MARKER } from '../../consultation/open-markers';
import { DEFAULT_LIVE_TOOL_PLAN, type FrozenLiveAgentSnapshot } from '../live-agent.port';
import { LiveDocumentationService } from '../live-documentation.service';

const TENANT = '01a19875-be86-7b6d-a38a-0bba2d846d90';
const CID = 'consultation-1149';
const LANE_SLUG = 'uat-orth-consultation';
const NOTE = 'Current Complaints: knee pain since surgery.';

const REVISIT_AGENT = 'uat-orth-summary-revisit';
const NEW_VISIT_AGENT = 'uat-orth-summary-new-visit';

/** The seeded agent as a publish would freeze it: a template artifact and NO context schema pin. */
function seededSpec(slug: string): ResolvedTextGenerationSpec {
  const agent = ARCAAI_UAT_AGENTS.find((row) => row.slug === slug);
  const prompt = ARCAAI_UAT_PROMPT_TEMPLATES.find((row) => row.agentSlug === slug);
  if (!agent || !prompt) throw new Error(`The seed no longer carries ${slug}`);
  const primary = {
    kind: 'primary',
    agent: { slug, versionId: agent.id, versionNumber: 1, tenantId: TENANT, source: 'explicit' },
    modelSlug: agent.modelSlug,
    provider: 'vllm',
    model: agent.modelSlug,
    resolvedPrompt: {
      source: 'template',
      promptTemplateId: prompt.id,
      promptVersionNumber: 1,
      content: prompt.content,
      variables: prompt.variables,
    },
    instruction: agent.instruction,
    parameters: { generation: { temperature: 0, maxTokens: 900 }, responseFormat: 'text' },
    tools: [],
    fundingTier: 'tenant',
    contextSchema: null,
  } as unknown as ResolvedTextCandidate;
  return { schemaVersion: 1, agent: {} as never, primary, fallback: { autoSwitch: true, chain: [] } } as ResolvedTextGenerationSpec;
}

const lane = (slug: string) => ({
  slug: LANE_SLUG,
  versionNumber: 1,
  stages: [
    { stageIndex: 0, nodes: [{ nodeId: 'capture', type: 'consultation.captureBinding', config: {}, inputs: [], onError: 'fail' }] },
    {
      stageIndex: 1,
      nodes: [
        {
          nodeId: 'n_summary',
          type: 'core.agent',
          config: { agentRef: { slug, versionNumber: 1 }, execution: { lane: 'realtime', cadence: 'perTurn' } },
          inputs: [{ fromNodeId: 'capture', fromPort: 'out', toPort: 'in' }],
          onError: 'degrade',
        },
      ],
    },
  ],
});

const snapshot = (): FrozenLiveAgentSnapshot => ({
  resolvedFrom: 'agent',
  agentId: 'agent-1',
  agentName: 'Agent',
  promptTemplateId: 'tmpl-1',
  promptVersionNumber: 1,
  stableUserPrefix: 'PREFIX.',
  systemPrompt: 'SESSION SYSTEM PROMPT.',
  toolPlan: DEFAULT_LIVE_TOOL_PLAN,
  frozenAt: '2026-11-04T00:00:00.000Z',
});

const textAgents = { resolve: vi.fn() };
const entitlements = { assertMeterQuota: vi.fn() };
const usageLedger = { recordUsage: vi.fn() };

/** `visitType` is what the client recorded at `open`; a same-day revisit keeps one consultation row. */
function buildService(slug: string, row: Record<string, unknown>) {
  const post = vi.fn().mockImplementation((url: string) =>
    Promise.resolve({
      data: url.includes('/generate') ? { summary: NOTE, stats: { provider: 'vllm', model: 'gemma', stop_reason: 'stop' } } : {},
    }),
  );
  textAgents.resolve.mockResolvedValue(seededSpec(slug));
  const effectiveSettings = {
    resolveEffective: vi.fn(async (key: string) =>
      key === CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY ? { value: true, sourceScope: 'tenant' } : { value: undefined, sourceScope: 'code-default' },
    ),
  };
  const assignments = {
    resolve: vi.fn(async (): Promise<ResolvedWorkflowAssignment> => ({ workflowDefinitionSlug: LANE_SLUG, source: 'tenant' })),
  };
  const definitions = {
    findPublishedBySlug: vi.fn(async (tenantId: string, definitionSlug: string) =>
      tenantId === TENANT && definitionSlug === LANE_SLUG ? { slug: LANE_SLUG, paletteKey: 'consultation', compiledConfig: lane(slug) } : null,
    ),
  };
  const env: Record<string, unknown> = { LIVE_DOC_MIN_INTERVAL_MS: '0', LIVE_DOC_TEXT_MAX_TOKENS: '1500' };
  const cache = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
    eval: vi.fn().mockResolvedValue(1),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn().mockResolvedValue(true),
  };
  const service = new LiveDocumentationService(
    { axiosRef: { post } } as never,
    { get: vi.fn().mockImplementation((k: string) => env[k]) } as never,
    cache as never,
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
    undefined,
    undefined,
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'vllm', model: 'tenant-default' }) } as never,
    { encrypt: vi.fn(), decrypt: vi.fn(), getSecretOptional: vi.fn().mockResolvedValue('svc-token') } as never,
    undefined,
    effectiveSettings as never,
    undefined,
    { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() } as never,
    { resolveForSession: vi.fn().mockResolvedValue(snapshot()) } as never,
    undefined,
    undefined,
    { findById: vi.fn(async (id: string) => ({ id, tenantId: TENANT, ...row })) } as never,
    assignments as never,
    definitions as never,
    undefined,
    undefined,
    undefined,
    textAgents as never,
    entitlements as never,
    usageLedger as never,
  );
  (service as unknown as { departmentRepository: { findById: () => Promise<{ name: string }> } }).departmentRepository = {
    findById: async () => ({ name: 'Orthopedics' }),
  };
  return { service, post };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** A resolved value as the prompt carries it: placeholders are moved to labelled data sections. */
const section = (key: string, value: string) => JSON.stringify(`--- ${key} ---\n${value}\n`).slice(1, -1);

/** The whole rendered request, as JSON: both the seeded template's body and its data sections. */
async function runEncounter(service: LiveDocumentationService, post: ReturnType<typeof vi.fn>) {
  post.mockClear();
  service.start({ consultationId: CID, tenantId: TENANT });
  await settle();
  service.ingestSegment(CID, { text: 'Knee is better since the operation.', isFinal: true, segmentId: 's1' });
  const payload = (await service.flush(CID)) as { sections?: unknown[]; metadata?: { degradeReason?: string } } | null;
  await service.stop(CID, { persistSnapshot: false });
  const requests = post.mock.calls.filter((call) => String(call[0]).includes('/generate')).map((call) => JSON.stringify(call[1]));
  return { payload, requests };
}

const visitRecorded = (visitType: string) => ({ departmentId: 'dept-orth', metadata: { [CONSULTATION_VISIT_TYPE_MARKER]: visitType } });

beforeEach(() => {
  vi.clearAllMocks();
  entitlements.assertMeterQuota.mockResolvedValue(undefined);
  usageLedger.recordUsage.mockResolvedValue({ recorded: 1 });
});

describe('BUG-1149 — a seeded `{{context.*}}` prompt renders on the realtime lane', () => {
  it('encounter 2 of a same-day revisit: the revisit agent reaches the model with its context filled in', async () => {
    const { service, post } = buildService(REVISIT_AGENT, visitRecorded('revisit'));

    await runEncounter(service, post); // encounter 1 of the row
    const { payload, requests } = await runEncounter(service, post); // encounter 2: a second session on one consultation

    expect(requests, 'the node degraded before any model call').toHaveLength(1);
    expect(requests[0]).toContain(section('context_current_department', 'Orthopedics'));
    expect(requests[0]).toContain(section('context_visit_type', 'revisit'));
    expect(requests[0]).toContain(section('context_safe_age', 'Unknown'));
    expect(requests[0]).toContain(section('context_safe_vitals', 'Not available'));
    expect(requests[0]).not.toContain('{{context.');
    expect(payload?.metadata?.degradeReason).toBeUndefined();
  });

  it('encounter 1 / a new visit fails the same way today, so the fix is not a revisit branch', async () => {
    const { service, post } = buildService(NEW_VISIT_AGENT, visitRecorded('new-visit'));

    const { requests } = await runEncounter(service, post);

    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain(section('context_visit_type', 'new-visit'));
    expect(requests[0]).not.toContain('{{context.');
  });

  it('the optional declared names that neither lane publishes keep the template`s own default', async () => {
    const { service, post } = buildService(REVISIT_AGENT, visitRecorded('revisit'));

    const { requests } = await runEncounter(service, post);

    expect(requests[0]).toContain(section('context_pre_summary_text', 'Not available'));
    expect(requests[0]).toContain(section('context_prior_visit_summary', 'None'));
  });
});

type RunContext = { trigger: Record<string, unknown> & { context: Record<string, unknown> }; vars: unknown; nodes: unknown };

describe('BUG-1149 — the run context is the durable lane`s shape, and nothing more', () => {
  const runContextOf = async (session: Record<string, unknown>): Promise<RunContext> => {
    const { service } = buildService(REVISIT_AGENT, visitRecorded('revisit'));
    return (service as unknown as { realtimeRunContext(s: Record<string, unknown>): Promise<RunContext> }).realtimeRunContext({
      consultationId: CID,
      tenantId: TENANT,
      summaryLanguage: 'en',
      departmentId: 'dept-orth',
      ...session,
    });
  };

  it('publishes each key flat AND under `trigger.context`, as `payload_refs.publish_trigger` does', async () => {
    const { trigger } = await runContextOf({ visitType: 'revisit' });

    const { context, ...flat } = trigger;
    expect(flat).toEqual(context);
    expect(context.visit_type).toBe('revisit');
  });

  it('an ABSENT visit type stays absent in both views, so a required variable degrades by name', async () => {
    const { trigger } = await runContextOf({});

    expect(trigger).not.toHaveProperty('visit_type');
    expect(trigger.context).not.toHaveProperty('visit_type');
  });
});
