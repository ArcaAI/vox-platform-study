/**
 * TASK-1188 J6 — the pre-summary JOB meters its model call.
 *
 * The direct path (`SummaryService.generatePreSummary`) writes `presummarize` + `guardrail.validate`
 * rows from TEXT's `usage_detail` / `guardrail_usage`; the BullMQ job ran the same generation and
 * wrote nothing. Asserted here: the rows the job writes, through the ledger port, with the same
 * fields as the summary path (tenant, provider, model, deployment, cost basis, connection,
 * attribution, trigger, leg) — one write per served attempt, BYOK tokens notional.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiCostBasis, AiDeploymentKind } from '@arcaai/domains';
import { PreSummaryProcessor } from '../pre-summary.processor';

const TENANT = 'tenant-1';
const CONSULTATION = { id: 'consult-1', tenantId: TENANT, departmentId: 'dept-1', parentConsultationId: null, doctorId: 'doctor-1' };

function usageDetail(overrides: Record<string, unknown> = {}) {
  return {
    task_id: 'text-task-1',
    provider: 'openai',
    model: 'gpt-5',
    endpoint_kind: 'openai.chat',
    interrupted: false,
    byok: false,
    occurred_at: '2026-11-23T10:00:00.000Z',
    prompt_tokens: 100,
    completion_tokens: 20,
    raw: { prompt_tokens: 100, completion_tokens: 20 },
    ...overrides,
  };
}

const guardrailUsage = {
  task_id: 'guard-1',
  provider: 'lm-studio',
  model: 'granite-guardian',
  endpoint_kind: 'lmstudio.chat',
  interrupted: false,
  byok: false,
  occurred_at: '2026-11-23T09:59:59.000Z',
  prompt_tokens: 300,
  completion_tokens: 4,
  raw: { prompt_tokens: 300, completion_tokens: 4 },
};

const providerFailure = () => Object.assign(new Error('provider failed'), { response: { status: 502, data: {} } });

function build(options: { post: ReturnType<typeof vi.fn>; walk?: unknown; ledger?: { recordUsage: ReturnType<typeof vi.fn> } }) {
  const usageLedger = options.ledger ?? { recordUsage: vi.fn().mockResolvedValue({ outboxIds: ['o-1'], events: 2 }) };
  const jobService = { notifyProgress: vi.fn(), notifyComplete: vi.fn(), notifyFailed: vi.fn() };
  const contextItemRepository = {
    findByConsultation: vi.fn().mockResolvedValue([{ id: 'note-1', content: 'Chest pain for three days.' }]),
    findById: vi.fn(),
    create: vi.fn().mockImplementation(async (entity: { content: string }) => ({ id: 'ctx-1', content: entity.content })),
    encryptContentIntoEntity: vi.fn(),
  };
  const harnessPolicyService = {
    resolveTextSelection: vi.fn(async () => ({ provider: 'openai', model: 'gpt-5', deploymentKind: 'CLOUD', agentSlug: 'clinic' })),
    resolveTextFallbackWalk: vi.fn(async () => options.walk ?? { selections: [] }),
  };
  const enrichment = { applyTextRuntimeProfile: vi.fn(), applyTenantProviderOverrides: vi.fn() };
  const processor = new PreSummaryProcessor(
    jobService as never,
    contextItemRepository as never,
    { findById: vi.fn().mockResolvedValue(CONSULTATION) } as never,
    { axiosRef: { post: options.post } } as never,
    { get: vi.fn(() => 'http://text.test') } as never,
    { resolve: vi.fn().mockResolvedValue({ resolvedFrom: 'tenant', template: 'Pre-Summary' }) } as never,
    {
      assemble: vi
        .fn()
        .mockResolvedValue({ userPrompt: 'assembled', systemPrompt: 'system', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' }),
    } as never,
    {
      recordJobStart: vi.fn(() => () => 1),
      recordWaitingDuration: vi.fn(),
      recordJobComplete: vi.fn(),
      recordJobFailed: vi.fn(),
      recordTextCallDuration: vi.fn(),
    } as never,
    { run: vi.fn(async (fn: () => Promise<unknown>) => fn()), set: vi.fn(), get: vi.fn() } as never,
    undefined, // secretsService
    harnessPolicyService as never,
    undefined, // configResolver
    undefined, // noteGenerationService
    enrichment as never,
    undefined, // visitTypes
    undefined, // effectiveSettings
    undefined, // tenantLock
    undefined, // contextJudge
    undefined, // contextItemVersionRepository
    undefined, // writingStyles
    usageLedger as never,
  );
  const job = {
    id: 'bull-1',
    timestamp: Date.now(),
    data: { jobId: 'job-1', consultationId: 'consult-1', tenantId: TENANT, userId: 'user-1', request: { options: {} } },
  } as never;
  const recorded = () =>
    usageLedger.recordUsage.mock.calls.map(
      (call) => call[0] as { common: Record<string, unknown>; units: Array<{ unit: string; quantity: unknown }> },
    );
  return { run: () => processor.process(job), recorded, jobService };
}

describe('PreSummaryProcessor — usage metering (TASK-1188 J6)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('writes the presummarize and guardrail.validate events for the served call, with the summary path fields', async () => {
    const h = build({
      post: vi
        .fn()
        .mockResolvedValue({ data: { summary: 'PRE', usage_detail: usageDetail({ connection_id: 'conn-1' }), guardrail_usage: guardrailUsage } }),
    });
    await h.run();

    const byOperation = Object.fromEntries(h.recorded().map((batch) => [batch.common.operation, batch]));
    expect(Object.keys(byOperation).sort()).toEqual(['guardrail.validate', 'presummarize']);
    expect(byOperation.presummarize.common).toMatchObject({
      tenantId: TENANT,
      provider: 'openai',
      model: 'gpt-5',
      deployment: AiDeploymentKind.CLOUD,
      costBasis: AiCostBasis.INTERNAL,
      connectionId: 'conn-1',
      consultationId: 'consult-1',
      doctorId: 'doctor-1',
      departmentId: 'dept-1',
      requestId: 'text-task-1',
      attributesJson: expect.objectContaining({ trigger: 'CONSULTATION', guardrail: 'screened' }),
    });
    expect(byOperation.presummarize.units).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ unit: 'INPUT_TOKEN', quantity: 100 }),
        expect.objectContaining({ unit: 'OUTPUT_TOKEN', quantity: 20 }),
      ]),
    );
    expect(byOperation['guardrail.validate'].common).toMatchObject({
      tenantId: TENANT,
      provider: 'lm-studio',
      model: 'granite-guardian',
      deployment: AiDeploymentKind.SELF_HOSTED,
      consultationId: 'consult-1',
      attributesJson: expect.objectContaining({ trigger: 'CONSULTATION' }),
    });
  });

  it('a BYOK call stays notional: BYOK deployment, BYOK_NOTIONAL tokens', async () => {
    const h = build({ post: vi.fn().mockResolvedValue({ data: { summary: 'PRE', usage_detail: usageDetail({ byok: true }) } }) });
    await h.run();

    const tokens = h.recorded().find((batch) => batch.common.operation === 'presummarize' && batch.common.costBasis === AiCostBasis.BYOK_NOTIONAL);
    expect(tokens?.common).toMatchObject({ tenantId: TENANT, provider: 'openai', deployment: AiDeploymentKind.BYOK });
    expect(h.recorded().filter((batch) => batch.common.costBasis === AiCostBasis.BYOK_NOTIONAL)).toHaveLength(1);
  });

  it('a walked chain writes ONE event set, for the candidate that served, marked with its leg', async () => {
    const walk = {
      selections: [{ provider: 'anthropic', model: 'claude', deploymentKind: 'CLOUD', candidateKind: 'platform-default' }],
      retry: { maxRetries: 3, totalBudgetMs: 300000 },
    };
    const post = vi
      .fn()
      .mockRejectedValueOnce(providerFailure())
      .mockResolvedValue({
        data: {
          summary: 'PRE',
          usage_detail: usageDetail({ task_id: 'text-task-2', provider: 'anthropic', model: 'claude', endpoint_kind: 'anthropic.messages' }),
        },
      });
    const h = build({ post, walk });
    await h.run();

    expect(post).toHaveBeenCalledTimes(2);
    const llm = h.recorded().filter((batch) => batch.common.operation === 'presummarize');
    expect(llm).toHaveLength(1);
    expect(llm[0].common).toMatchObject({
      provider: 'anthropic',
      model: 'claude',
      requestId: 'text-task-2',
      attributesJson: expect.objectContaining({ leg: 'platform-default' }),
    });
  });

  it('TEXT reporting no usage block records nothing rather than a row saying nothing happened', async () => {
    const h = build({ post: vi.fn().mockResolvedValue({ data: { summary: 'PRE' } }) });
    await h.run();
    expect(h.recorded()).toEqual([]);
  });

  it('a ledger failure never fails the job (the pre-summary is still stored and completed)', async () => {
    const ledger = { recordUsage: vi.fn().mockRejectedValue(new Error('ledger down')) };
    const h = build({ post: vi.fn().mockResolvedValue({ data: { summary: 'PRE', usage_detail: usageDetail() } }), ledger });
    await expect(h.run()).resolves.toMatchObject({ contextItemId: 'ctx-1' });
    expect(h.jobService.notifyComplete).toHaveBeenCalled();
  });
});
