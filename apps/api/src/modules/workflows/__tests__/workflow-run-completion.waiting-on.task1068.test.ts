/**
 * TASK-1068 — the completion watcher folds what a consultation's governing run is WAITING on into
 * the marker: a `run.paused` (reason `guardrail_hold`) sets `GUARDRAIL_HOLD`; the next step event
 * clears it; a terminal stamp drops it. A standalone run writes nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import type { RunAppendInput } from '@arcaai/async-contract';
import { RunEventStreamHub } from '../run-event-stream-hub';
import { WorkflowRunCompletionService } from '../workflow-run-completion.service';
import { FakeRedisServer } from './fake-redis-streams';

const TENANT = '50000000-0000-0000-0000-000000000000';
const RUN_ID = '01a08a8d-65fb-742b-824e-1c94af991068';
const CONSULTATION = '01a08a8d-651c-0000-0000-000000001068';
const PAUSED_AT = '2026-10-14T10:00:00.000Z';
const CONFIG = {
  isRedisConfigured: () => true,
  getRedisConnectionSpec: () => ({ mode: 'standalone', endpoints: [{ host: 'h', port: 1 }], tls: false }),
};
const ev = (input: Omit<RunAppendInput, 'runId' | 'ts'>, ts = PAUSED_AT): RunAppendInput => ({ runId: RUN_ID, ts, ...input });

function build(server: FakeRedisServer) {
  const hub = new RunEventStreamHub(CONFIG as never, undefined);
  hub.connectionFactory = () => server.connection() as never;
  const runs = { recordRunFinished: vi.fn().mockResolvedValue({}) };
  const cls = { run: vi.fn((fn: () => unknown) => fn()), set: vi.fn() };
  const order: string[] = [];
  const harnessInternal = {
    failGovernedRun: vi.fn().mockResolvedValue({ transitioned: false }),
    recordGovernedRunCompleted: vi.fn(async () => void order.push('completed')),
    recordGovernedRunEnded: vi.fn().mockResolvedValue(undefined),
    recordGovernedRunWaiting: vi.fn(async (_c: string, input: { waitingOn: string | null }) => void order.push(`waiting:${input.waitingOn}`)),
  };
  const service = new WorkflowRunCompletionService(runs as never, cls as never, hub, harnessInternal as never);
  return { service, hub, runs, harnessInternal, order };
}

async function until(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not reached');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const paused = () => ev({ type: 'run.paused', data: { reason: 'guardrail_hold', noticeId: 'n-1', nodeId: 'n_note' } });
const nodeStarted = () => ev({ type: 'node.started', nodeId: 'n_note', data: { kind: 'core.agent' } }, '2026-10-14T10:05:00.000Z');
const completed = () =>
  ev(
    { type: 'run.completed', data: { status: 'COMPLETED', durationMs: 5, tokens: { in: 0, out: 0 } }, retentionSeconds: 60 },
    '2026-10-14T10:06:00.000Z',
  );

describe('completion watcher — governingRun.waitingOn', () => {
  it('a guardrail pause sets GUARDRAIL_HOLD (since the pause), the next step clears it, then the run completes', async () => {
    const server = new FakeRedisServer();
    server.appendV2(paused());
    server.appendV2(nodeStarted());
    server.appendV2(completed());
    const { service, hub, harnessInternal, order } = build(server);

    service.watch(TENANT, RUN_ID, CONSULTATION);
    await until(() => order.includes('completed'));

    expect(harnessInternal.recordGovernedRunWaiting).toHaveBeenNthCalledWith(1, CONSULTATION, {
      tenantId: TENANT,
      runId: RUN_ID,
      waitingOn: 'GUARDRAIL_HOLD',
      at: new Date(PAUSED_AT),
    });
    expect(harnessInternal.recordGovernedRunWaiting).toHaveBeenNthCalledWith(2, CONSULTATION, { tenantId: TENANT, runId: RUN_ID, waitingOn: null });
    expect(order).toEqual(['waiting:GUARDRAIL_HOLD', 'waiting:null', 'completed']);
    await hub.onModuleDestroy();
  });

  it('a step event with no wait outstanding writes nothing', async () => {
    const server = new FakeRedisServer();
    server.appendV2(nodeStarted());
    server.appendV2(completed());
    const { service, hub, harnessInternal, order } = build(server);
    service.watch(TENANT, RUN_ID, CONSULTATION);
    await until(() => order.includes('completed'));
    expect(harnessInternal.recordGovernedRunWaiting).not.toHaveBeenCalled();
    await hub.onModuleDestroy();
  });

  it('a standalone run records no wait', async () => {
    const server = new FakeRedisServer();
    server.appendV2(paused());
    server.appendV2(completed());
    const { service, hub, runs, harnessInternal } = build(server);
    service.watch(TENANT, RUN_ID);
    await until(() => runs.recordRunFinished.mock.calls.length > 0);
    expect(harnessInternal.recordGovernedRunWaiting).not.toHaveBeenCalled();
    await hub.onModuleDestroy();
  });
});
