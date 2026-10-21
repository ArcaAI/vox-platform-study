/**
 * TASK-1083 — the draft-agent bench answers with its SERVER-measured run metrics.
 *
 * `finalize` already reads the finished task back from TEXT; the same read now yields latency, time
 * to first token, tokens, a price-book cost estimate, provider and model. Metrics decorate a result
 * the author is waiting for, so an unwired or failing metrics service must never fail it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentDraftTestService } from '../agent-draft-test.service';

const TENANT = '50000000-0000-0000-0000-000000000000';

const usageDetail = {
  task_id: 'task-1',
  provider: 'lm-studio',
  model: 'gemma',
  endpoint_kind: 'openai.chat',
  occurred_at: '2026-10-21T10:00:00.000Z',
  prompt_tokens: 120,
  completion_tokens: 40,
  total_ms: 4200,
  ttft_ms: 310,
};

const METRICS = {
  latencyMs: 4200,
  ttftMs: 310,
  inputTokens: 120,
  outputTokens: 40,
  costEstimate: null,
  provider: 'lm-studio',
  model: 'gemma',
};

const get = vi.fn();

function makeTransport(runMetrics?: unknown) {
  return new AgentDraftTestService(
    { get: vi.fn(() => TENANT) } as never,
    { axiosRef: { post: vi.fn(), get } } as never,
    { get: vi.fn(() => 'http://text.test') } as never,
    undefined as never, // secretsService
    undefined as never, // textRequestEnrichment
    { assertMeterQuota: vi.fn() } as never,
    undefined as never, // usageLedger
    undefined as never, // credentials
    undefined as never, // computeDevice
    runMetrics as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  get.mockResolvedValue({
    data: { status: 'completed', content: 'draft', provider: 'lm-studio', model: 'gemma', usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 }, usage_detail: usageDetail },
  });
});

describe('AgentDraftTestService.finalize — run metrics (TASK-1083)', () => {
  it('returns the server-measured metrics read off TEXT`s usage block', async () => {
    const measureFromTextUsage = vi.fn().mockResolvedValue(METRICS);

    const outcome = await makeTransport({ measureFromTextUsage }).finalize(TENANT, 'task-1');

    expect(outcome.runMetrics).toEqual(METRICS);
    expect(measureFromTextUsage).toHaveBeenCalledWith(
      TENANT,
      usageDetail,
      expect.objectContaining({ provider: 'lm-studio', model: 'gemma', inputTokens: 120, outputTokens: 40 }),
    );
    // The existing contract is untouched.
    expect(outcome).toMatchObject({ output: 'draft', provider: 'lm-studio', model: 'gemma', usage: { promptTokens: 120, completionTokens: 40, totalTokens: 160 } });
  });

  it('omits runMetrics when the metrics service is not wired', async () => {
    const outcome = await makeTransport().finalize(TENANT, 'task-1');

    expect(outcome.runMetrics).toBeUndefined();
    expect(outcome.output).toBe('draft');
  });

  it('still answers when measuring throws', async () => {
    const outcome = await makeTransport({ measureFromTextUsage: vi.fn().mockRejectedValue(new Error('boom')) }).finalize(TENANT, 'task-1');

    expect(outcome.runMetrics).toBeUndefined();
    expect(outcome.output).toBe('draft');
  });
});
