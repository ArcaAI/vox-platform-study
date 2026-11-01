/**
 * TASK-1114 (OD-7, AC-11) — `getRunTrace` attaches the historical per-call metrics of each node
 * (`RunNodeRollupResponse.calls`) from ONE batched `AiActivityRun` read for the run.
 */
import { describe, expect, it, vi } from 'vitest';
import { WorkflowRunFactory } from '@arcaai/domains';
import { WorkflowRunService, interpreterSessionId } from '../workflow-run.service';

const TENANT = 'tenant-1';
const RUN_ID = 'run-1';

function step(seq: number, name: string, nodeId: string | null) {
  return {
    seq,
    name,
    nodeId,
    status: 'OK',
    startedAt: `2026-11-01T10:00:0${seq}.000Z`,
    endedAt: `2026-11-01T10:00:0${seq}.500Z`,
    durationMs: 500,
    errorCode: null,
  };
}

function row(over: Record<string, unknown>) {
  return {
    nodeId: 'n1',
    status: 'OK',
    provider: 'openai',
    model: 'gpt-x',
    callIndex: 0,
    startedAt: new Date('2026-11-01T10:00:01.000Z'),
    endedAt: new Date('2026-11-01T10:00:02.000Z'),
    durationMs: 1000,
    tokensIn: 10,
    tokensOut: 20,
    stopReason: 'stop',
    usageRequestId: 'req-1',
    costMicros: 2500n,
    costBasis: 'INTERNAL',
    errorCode: null,
    agentSlug: 'a',
    agentVersion: 2,
    promptTemplateId: 'pt',
    promptVersion: 3,
    ...over,
  };
}

function build(rows: unknown[]) {
  const run = WorkflowRunFactory.CreateRun({
    tenantId: TENANT,
    workflowVersionId: 'wfv-1',
    workflowSlug: 'wf',
    workflowVersionNumber: 1,
    definitionName: 'WF',
    sessionId: interpreterSessionId(RUN_ID),
    runId: RUN_ID,
    trigger: 't',
    startedAt: new Date('2026-11-01T10:00:00.000Z'),
  });
  const workflowRunRepository = { findByRunKey: vi.fn().mockResolvedValue(run) };
  const trajectory = {
    listSteps: vi.fn().mockResolvedValue({
      items: [step(1, 'llm', 'n1'), step(2, 'ner', 'n2'), step(3, 'sink', 'n3')],
      nextCursor: null,
      hasMore: false,
      limit: 100,
    }),
  };
  const activityRepo = { findAll: vi.fn().mockResolvedValue(rows) };
  const service = new WorkflowRunService(
    workflowRunRepository as never,
    { emit: vi.fn() } as never,
    { get: vi.fn() } as never,
    trajectory as never,
    undefined,
    undefined,
    activityRepo as never,
  );
  return { service, activityRepo };
}

describe('getRunTrace — per-node calls', () => {
  it('reads AiActivityRun once, tenant-scoped, grouped and ordered per node', async () => {
    const { service, activityRepo } = build([
      row({ nodeId: 'n1', callIndex: 0, usageRequestId: 'a' }),
      row({ nodeId: 'n1', callIndex: 1, status: 'ERROR', errorCode: 'RATE_LIMIT', usageRequestId: 'b', startedAt: new Date('2026-11-01T10:00:03.000Z') }),
      row({ nodeId: 'n2', callIndex: 0, status: 'TIMEOUT', usageRequestId: 'c' }),
    ]);

    const trace = await service.getRunTrace(TENANT, RUN_ID);

    expect(activityRepo.findAll).toHaveBeenCalledTimes(1);
    expect(activityRepo.findAll.mock.calls[0][0].where).toMatchObject({ tenantId: TENANT, workflowRunId: RUN_ID });
    expect(trace.nodes[0].calls.map((c) => [c.attempt, c.outcome, c.requestId])).toEqual([
      [1, 'ok', 'a'],
      [2, 'error', 'b'],
    ]);
    expect(trace.nodes[1].calls.map((c) => c.outcome)).toEqual(['error']);
    expect(trace.nodes[2].calls).toEqual([]);
  });

  it('maps the model.response vocabulary', async () => {
    const { service } = build([row({})]);
    const [call] = (await service.getRunTrace(TENANT, RUN_ID)).nodes[0].calls;
    expect(call).toMatchObject({
      attempt: 1,
      provider: 'openai',
      model: 'gpt-x',
      outcome: 'ok',
      finishReason: 'stop',
      latencyMs: 1000,
      tokens: { in: 10, out: 20 },
      costEstimate: { amount: 0.0025, currency: 'USD' },
      requestId: 'req-1',
      startedAt: '2026-11-01T10:00:01.000Z',
      endedAt: '2026-11-01T10:00:02.000Z',
      agentSlug: 'a',
      agentVersion: 2,
      promptTemplateId: 'pt',
      promptVersion: 3,
    });
  });

  it('omits optional metrics a row does not carry', async () => {
    const { service } = build([row({ tokensIn: null, tokensOut: null, costMicros: null, stopReason: null, usageRequestId: null, durationMs: null })]);
    const [call] = (await service.getRunTrace(TENANT, RUN_ID)).nodes[0].calls;
    expect(call.tokens).toBeUndefined();
    expect(call.costEstimate).toBeUndefined();
    expect(call.finishReason).toBeUndefined();
    expect(call.requestId).toBeUndefined();
    expect(call.latencyMs).toBeUndefined();
  });
});
