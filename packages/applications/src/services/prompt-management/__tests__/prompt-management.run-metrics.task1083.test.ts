/**
 * TASK-1083 — a finalized prompt-template test run reports its SERVER-measured metrics and leaves a
 * `PromptUsageRecord` the "Recent runs" list can show them from.
 *
 *  - the finalize answer carries `runMetrics` (latency, ttft, tokens, cost estimate, provider, model)
 *    read off TEXT's own usage block — never off the browser;
 *  - the same metrics are persisted on the usage record's `_metadata`, tagged as a test run, with NO
 *    prompt/output text;
 *  - recording is best-effort: a failing write or an unwired metrics service never fails the result
 *    the author is waiting for;
 *  - the "Recent runs" read maps the persisted metrics back out.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PromptManagementService } from '../prompt-management.service';

const TENANT = 'tenant-1';

const usageDetail = () => ({
  task_id: 'task-1',
  provider: 'lm-studio',
  model: 'medgemma',
  endpoint_kind: 'openai.chat',
  interrupted: false,
  byok: false,
  occurred_at: '2026-10-21T10:00:00.000Z',
  prompt_tokens: 200,
  completion_tokens: 60,
  total_ms: 5400,
  ttft_ms: 380,
  raw: { prompt_tokens: 200, completion_tokens: 60 },
});

const METRICS = {
  latencyMs: 5400,
  ttftMs: 380,
  inputTokens: 200,
  outputTokens: 60,
  costEstimate: { amount: 0.0012, currency: 'USD' },
  provider: 'lm-studio',
  model: 'medgemma',
};

const template = () => ({
  id: 'tpl-1',
  tenantId: TENANT,
  scope: 'TENANT_DEFAULT',
  category: 'GENERAL',
  content: 'Summarize the case.',
  variables: null,
  version: 1,
  lastTestScore: null as number | null,
  lastTestOutput: null as string | null,
  lastTestAt: null as Date | null,
});

function makeService(opts: { create?: ReturnType<typeof vi.fn>; runMetrics?: unknown; findAll?: unknown[] } = {}) {
  const create = opts.create ?? vi.fn().mockImplementation(async (entity: unknown) => entity);
  const measureFromTextUsage = vi.fn().mockResolvedValue(METRICS);
  const runMetrics = opts.runMetrics === undefined ? { measureFromTextUsage } : opts.runMetrics;
  const usageRepo = {
    create,
    findAll: vi.fn().mockResolvedValue(opts.findAll ?? []),
    count: vi.fn().mockResolvedValue((opts.findAll ?? []).length),
  };
  const get = vi.fn().mockResolvedValue({
    data: { status: 'completed', content: 'a reasonably long generated answer for the scorer to chew on', usage_detail: usageDetail() },
  });
  const service = new PromptManagementService(
    {
      findById: vi.fn().mockResolvedValue(template()),
      encryptFieldsIntoEntity: vi.fn().mockResolvedValue(undefined),
      updateWithVersion: vi.fn().mockResolvedValue({ id: 'tpl-1', version: 2 }),
    } as never,
    { findByVersionNumber: vi.fn().mockResolvedValue({ content: 'pinned content', variables: null }) } as never,
    usageRepo as never,
    {} as never, // departmentService
    { emit: vi.fn() } as never,
    {
      get: vi.fn((key: string) =>
        key === 'tenantId' ? TENANT : key === 'userAbility' ? { can: () => true } : key === 'user' ? { id: 'user-1' } : key === 'userId' ? 'user-1' : undefined,
      ),
      set: vi.fn(),
    } as never,
    {} as never, // databaseService
    { axiosRef: { get, post: vi.fn() } } as never,
    { get: vi.fn(() => 'http://text.test') } as never,
    { getSecretOptional: vi.fn().mockResolvedValue('') } as never,
    undefined, // userProfileService
    undefined, // entitlements
    undefined, // promotionGate
    undefined, // aiModelRepository
    undefined, // goldenCaseRepository
    undefined, // textRequestEnrichment
    undefined, // textAgents
    undefined, // usageLedgerService
    undefined, // computeDevice
    undefined, // governedPrompts
    undefined, // confirmations
    runMetrics as never,
  );
  return { service, usageRepo, create, measureFromTextUsage };
}

const finalize = (service: PromptManagementService, extra: Record<string, unknown> = {}) =>
  service.finalizePromptTemplateTest('tpl-1', { taskId: 'task-1', expectedVersion: 1, ...extra } as never);

beforeEach(() => vi.clearAllMocks());

describe('PromptManagementService.finalizePromptTemplateTest — run metrics (TASK-1083)', () => {
  it('answers with the server-measured metrics read off TEXT`s usage block', async () => {
    const { service, measureFromTextUsage } = makeService();

    const result = await finalize(service);

    expect(result.runMetrics).toEqual(METRICS);
    expect(measureFromTextUsage).toHaveBeenCalledWith(TENANT, usageDetail(), expect.objectContaining({ provider: null, model: null }));
  });

  it('persists a usage record for the run: template, pinned version, caller, and the metrics tagged as a test', async () => {
    const { service, create } = makeService();

    await finalize(service, { versionNumber: 3 });

    expect(create).toHaveBeenCalledTimes(1);
    const entity = create.mock.calls[0][0] as Record<string, unknown>;
    expect(entity).toMatchObject({ tenantId: TENANT, promptTemplateId: 'tpl-1', promptVersionNumber: 3, doctorId: 'user-1' });
    expect(entity.metaData).toEqual({ source: 'PROMPT_TEST', runMetrics: METRICS });
  });

  it('records a draft run with a null version number', async () => {
    const { service, create } = makeService();

    await finalize(service);

    expect((create.mock.calls[0][0] as { promptVersionNumber: number | null }).promptVersionNumber).toBeNull();
  });

  it('never stores the prompt or the generated output in the record', async () => {
    const { service, create } = makeService();

    await finalize(service);

    expect(JSON.stringify((create.mock.calls[0][0] as { metaData: unknown }).metaData)).not.toMatch(/reasonably long generated answer|Summarize the case/);
  });

  it('still answers with the result when the record write fails', async () => {
    const { service } = makeService({ create: vi.fn().mockRejectedValue(new Error('db down')) });

    const result = await finalize(service);

    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.runMetrics).toEqual(METRICS);
  });

  it('omits runMetrics and writes no record when the metrics service is not wired', async () => {
    const { service, create } = makeService({ runMetrics: null });

    const result = await finalize(service);

    expect(result.runMetrics).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('PromptManagementService.listUsageRecords — run metrics (TASK-1083)', () => {
  const row = (metaData: unknown) => ({
    id: 'u-1',
    promptTemplateId: 'tpl-1',
    promptVersionNumber: 2,
    consultationId: null,
    doctorId: 'user-1',
    departmentId: null,
    createdAt: new Date('2026-10-21T10:00:00Z'),
    metaData,
  });

  it('maps a test run`s persisted metrics back out, with its source', async () => {
    const { service } = makeService({ findAll: [row({ source: 'PROMPT_TEST', runMetrics: METRICS })] });

    const page = await service.listUsageRecords({ promptTemplateId: 'tpl-1' });

    expect(page.data[0]).toMatchObject({ id: 'u-1', source: 'PROMPT_TEST', runMetrics: METRICS });
  });

  it('answers null for a record that carries none (a consultation resolution)', async () => {
    const { service } = makeService({ findAll: [row(undefined)] });

    const page = await service.listUsageRecords({ promptTemplateId: 'tpl-1' });

    expect(page.data[0].runMetrics).toBeNull();
    expect(page.data[0].source).toBeNull();
  });

  it('ignores a malformed metadata blob instead of throwing', async () => {
    const { service } = makeService({ findAll: [row({ source: 42, runMetrics: 'nope' })] });

    const page = await service.listUsageRecords({ promptTemplateId: 'tpl-1' });

    expect(page.data[0].runMetrics).toBeNull();
    expect(page.data[0].source).toBeNull();
  });
});
