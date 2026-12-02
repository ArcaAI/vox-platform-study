/**
 * TASK-1188 H6 (Phase 2 leftover, lane 3d-ledger) — the pre-summary JOB writes its `AiActivityRun`.
 *
 * The direct path (`SummaryService.persistSummaryMetaWithUsage`) records a PRE_SUMMARY run beside its
 * ledger rows; the BullMQ job metered the call (J6) but wrote no run, so a pre-summary produced by
 * the job — a BYO one included — was missing from the activity views. The run is built by the SAME
 * `buildTextActivityRun` from TEXT's usage block, so run and bill agree on provider, model,
 * deployment and cost basis, and it names the item version the call produced. Best-effort, like the
 * metering: a failed record never fails the job.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiActivityKind, AiActivityRunStatus, AiCostBasis, AiDeploymentKind } from '@arcaai/domains';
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

function build(options: {
  post: ReturnType<typeof vi.fn>;
  walk?: unknown;
  ledger?: { recordUsage: ReturnType<typeof vi.fn> };
  activityRuns?: { record: ReturnType<typeof vi.fn> };
}) {
  const activityRuns = options.activityRuns ?? { record: vi.fn().mockResolvedValue(undefined) };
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
    undefined, // computeDevice
    activityRuns as never,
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
  return { run: () => processor.process(job), recorded, jobService, activityRuns };
}

describe('PreSummaryProcessor — activity run (TASK-1188 H6)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('records one PRE_SUMMARY run for the served call, agreeing with its usage rows', async () => {
    const h = build({ post: vi.fn().mockResolvedValue({ data: { summary: 'PRE', usage_detail: usageDetail({ byok: true }) } }) });
    await h.run();

    expect(h.activityRuns.record).toHaveBeenCalledTimes(1);
    expect(h.activityRuns.record.mock.calls[0][0]).toMatchObject({
      tenantId: TENANT,
      runKey: 'text:consult-1:text-task-1:0',
      consultationId: 'consult-1',
      activityKind: AiActivityKind.PRE_SUMMARY,
      status: AiActivityRunStatus.OK,
      provider: 'openai',
      model: 'gpt-5',
      deployment: AiDeploymentKind.BYOK,
      costBasis: AiCostBasis.BYOK_NOTIONAL,
      tokensIn: 100,
      tokensOut: 20,
      usageRequestId: 'llm:text-task-1',
      contextItemId: 'ctx-1',
      outputVersionNumber: 1,
    });
  });

  it('records no run when TEXT reported no usage block (nothing to key it on)', async () => {
    const h = build({ post: vi.fn().mockResolvedValue({ data: { summary: 'PRE' } }) });
    await h.run();
    expect(h.activityRuns.record).not.toHaveBeenCalled();
  });

  it('a failed run record never fails the job', async () => {
    const h = build({
      post: vi.fn().mockResolvedValue({ data: { summary: 'PRE', usage_detail: usageDetail() } }),
      activityRuns: { record: vi.fn().mockRejectedValue(new Error('db down')) },
    });
    await expect(h.run()).resolves.toMatchObject({ contextItemId: 'ctx-1' });
    expect(h.jobService.notifyComplete).toHaveBeenCalled();
  });
});
