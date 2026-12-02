/**
 * TASK-1068 — governing-run completion is restart-safe and follows the consultation's auto-close.
 *
 *   (a) a consultation's governing-run watcher stays until the consultation would auto-close (plus
 *       grace), recomputed while it waits; a standalone run keeps its fixed ceiling;
 *   (b) `reconcileOrphanedRuns` (boot + sweep tick) records consultation runs that lost their
 *       watcher and re-attaches one to those still running;
 *   (c) `reconcileGoverningRun` is the one-run check the auto-close sweep runs before closing;
 *   and every terminal outcome — FAILED / TIMED_OUT / CANCELED included — reaches the marker.
 */
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORKFLOW_RUNS_TERMINAL_CHECK_SECONDS_KEY } from '@arcaai/applications';
import { RunEventStreamHub } from '../run-event-stream-hub';
import { WorkflowRunCompletionService } from '../workflow-run-completion.service';
import { FakeRedisServer } from './fake-redis-streams';

const TENANT = '22222222-2222-2222-2222-222222222222';
const RUN_ID = '01a08a8d-65fb-742b-824e-1c94af99e898';
const CONSULTATION = '01a08a8d-651c-0000-0000-000000000001';
const CONFIG = {
  isRedisConfigured: () => true,
  getRedisConnectionSpec: () => ({ mode: 'standalone', endpoints: [{ host: 'h', port: 1 }], tls: false }),
};
const MIN = 60_000;

interface Opts {
  checkSeconds?: number;
  policy?: unknown;
  consultation?: () => Record<string, unknown> | null;
  upstream?: Record<string, string>;
  rows?: Array<Record<string, unknown>>;
}

function build(server: FakeRedisServer, opts: Opts = {}) {
  const settings = {
    resolvePlatform: vi.fn((key: string) => ({
      key,
      value: key === WORKFLOW_RUNS_TERMINAL_CHECK_SECONDS_KEY ? (opts.checkSeconds ?? 60) : undefined,
    })),
    resolve: vi.fn((key: string) => ({ key, value: key === 'consultation.autoClose' ? opts.policy : 'UTC' })),
  };
  const hub = new RunEventStreamHub(CONFIG as never, settings as never);
  hub.connectionFactory = () => server.connection() as never;
  const runs = { recordRunFinished: vi.fn().mockResolvedValue({}) };
  const cls = { run: vi.fn((fn: () => unknown) => fn()), set: vi.fn() };
  const harnessInternal = {
    failGovernedRun: vi.fn().mockResolvedValue({ transitioned: false }),
    recordGovernedRunCompleted: vi.fn().mockResolvedValue(undefined),
    recordGovernedRunEnded: vi.fn().mockResolvedValue(undefined),
  };
  const harnessGateway = {
    getWorkflowRun: vi.fn(async (runId: string) => ({
      runId,
      status: opts.upstream?.[runId] ?? 'RUNNING',
      stages: [],
      startedAt: null,
      endedAt: null,
    })),
  };
  const consultations = { findByIdOrNull: vi.fn(async () => (opts.consultation ? opts.consultation() : null)) };
  const workflowRuns = { findRunningConsultationRuns: vi.fn(async () => opts.rows ?? []) };
  const service = new WorkflowRunCompletionService(
    runs as never,
    cls as never,
    hub,
    harnessInternal as never,
    harnessGateway as never,
    settings as never,
    undefined,
    consultations as never,
    workflowRuns as never,
  );
  return { service, hub, runs, harnessInternal, harnessGateway, consultations, workflowRuns };
}

async function until(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not reached');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

afterEach(() => vi.useRealTimers());

describe('every terminal outcome reaches the governing marker', () => {
  it('FAILED: the lifecycle path AND the marker-only stamp (an approved/closed consultation is not left RUNNING)', async () => {
    const { service, harnessInternal } = build(new FakeRedisServer());
    await service.recordTerminal(TENANT, RUN_ID, 'FAILED', 'OUTPUT_INVALID', '2026-10-14T10:00:00.000Z', CONSULTATION);
    expect(harnessInternal.failGovernedRun).toHaveBeenCalled();
    expect(harnessInternal.recordGovernedRunEnded).toHaveBeenCalledWith(
      CONSULTATION,
      expect.objectContaining({
        tenantId: TENANT,
        runId: RUN_ID,
        status: 'FAILED',
        reason: 'OUTPUT_INVALID',
        at: new Date('2026-10-14T10:00:00.000Z'),
      }),
    );
  });

  it('CANCELED: stamped on the marker, no failure path', async () => {
    const { service, harnessInternal } = build(new FakeRedisServer());
    await service.recordTerminal(TENANT, RUN_ID, 'CANCELED', 'CANCELED', '2026-10-14T10:00:00.000Z', CONSULTATION);
    expect(harnessInternal.failGovernedRun).not.toHaveBeenCalled();
    expect(harnessInternal.recordGovernedRunEnded).toHaveBeenCalledWith(CONSULTATION, expect.objectContaining({ status: 'CANCELED' }));
  });

  it('a standalone run touches no marker', async () => {
    const { service, harnessInternal } = build(new FakeRedisServer());
    await service.recordTerminal(TENANT, RUN_ID, 'CANCELED', 'CANCELED', '2026-10-14T10:00:00.000Z', null);
    expect(harnessInternal.recordGovernedRunEnded).not.toHaveBeenCalled();
  });
});

describe('(a) the consultation watcher follows auto-close', () => {
  it('ends once the consultation is past its auto-close moment + grace, after one last harness check', async () => {
    const server = new FakeRedisServer();
    const { service, hub, harnessGateway } = build(server, {
      policy: { mode: 'idle', idleMinutes: 15, dailyAt: null },
      consultation: () => ({ id: CONSULTATION, tenantId: TENANT, lastActivityAt: new Date(Date.now() - 3 * 24 * 60 * MIN), closedAt: null }),
    });
    expect(service.watch(TENANT, RUN_ID, CONSULTATION)).toBe(true);
    await until(() => service.activeWatchers === 0);
    expect(harnessGateway.getWorkflowRun).toHaveBeenCalledWith(RUN_ID);
    await service.onModuleDestroy();
    await hub.onModuleDestroy();
  });

  it('a closed consultation ends the watcher once the grace after the close has passed', async () => {
    const server = new FakeRedisServer();
    const { service, hub } = build(server, {
      consultation: () => ({
        id: CONSULTATION,
        tenantId: TENANT,
        lastActivityAt: new Date(Date.now() - 2 * 60 * MIN),
        closedAt: new Date(Date.now() - 31 * MIN),
      }),
    });
    service.watch(TENANT, RUN_ID, CONSULTATION);
    await until(() => service.activeWatchers === 0);
    await service.onModuleDestroy();
    await hub.onModuleDestroy();
  });

  it('new activity pushes the deadline out (recomputed while waiting), and it ends at the new one', async () => {
    vi.useFakeTimers();
    const server = new FakeRedisServer();
    const start = Date.now();
    let reads = 0;
    const { service, hub, consultations } = build(server, {
      checkSeconds: 60,
      policy: { mode: 'idle', idleMinutes: 15, dailyAt: null },
      // First read: the deadline is 2 s away. Every later read: the clinician was just active.
      consultation: () => ({
        id: CONSULTATION,
        tenantId: TENANT,
        lastActivityAt: new Date(reads++ === 0 ? start - 45 * MIN + 2_000 : start + 3_000),
        closedAt: null,
      }),
    });
    service.watch(TENANT, RUN_ID, CONSULTATION);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(service.activeWatchers).toBe(1);
    expect(consultations.findByIdOrNull.mock.calls.length).toBeGreaterThanOrEqual(2);

    await vi.advanceTimersByTimeAsync(47 * MIN);
    expect(service.activeWatchers).toBe(0);
    await service.onModuleDestroy();
    await hub.onModuleDestroy();
  });

  it('a standalone run keeps its fixed ceiling and reads no consultation', async () => {
    const server = new FakeRedisServer();
    const { service, hub, consultations } = build(server);
    service.watch(TENANT, RUN_ID);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(service.activeWatchers).toBe(1);
    expect(consultations.findByIdOrNull).not.toHaveBeenCalled();
    await service.onModuleDestroy();
    await hub.onModuleDestroy();
  });
});

describe('(c) reconcileGoverningRun — the check auto-close runs before it closes', () => {
  it('records a run the harness reports terminal and says so', async () => {
    const { service, runs, harnessInternal } = build(new FakeRedisServer(), { upstream: { [RUN_ID]: 'SUCCEEDED' } });
    await expect(service.reconcileGoverningRun(TENANT, RUN_ID, CONSULTATION)).resolves.toBe('terminal');
    expect(runs.recordRunFinished).toHaveBeenCalledWith(
      expect.objectContaining({ runId: RUN_ID, status: 'COMPLETED', consultationId: CONSULTATION }),
    );
    expect(harnessInternal.recordGovernedRunCompleted).toHaveBeenCalledWith(CONSULTATION, expect.objectContaining({ runId: RUN_ID }));
  });

  it("'running' while the harness says so; 'unknown' when it cannot answer — never throws", async () => {
    const { service, runs, harnessGateway } = build(new FakeRedisServer());
    await expect(service.reconcileGoverningRun(TENANT, RUN_ID, CONSULTATION)).resolves.toBe('running');
    harnessGateway.getWorkflowRun.mockRejectedValueOnce(new Error('harness down'));
    await expect(service.reconcileGoverningRun(TENANT, RUN_ID, CONSULTATION)).resolves.toBe('unknown');
    expect(runs.recordRunFinished).not.toHaveBeenCalled();
  });

  // TASK-1180 noise budget (contract §4.1): the sweep re-checks the same runs every tick, so a run
  // the harness keeps refusing is reported when it starts failing, not on every tick.
  it('warns once while the same run keeps failing, and again only after it recovered and failed anew', async () => {
    const { service, harnessGateway } = build(new FakeRedisServer());
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const aboutRun = () => warn.mock.calls.filter(([entry]) => (entry as { runId?: string }).runId === RUN_ID).length;
    harnessGateway.getWorkflowRun.mockRejectedValueOnce(new Error('Request failed with status code 404'));
    harnessGateway.getWorkflowRun.mockRejectedValueOnce(new Error('Request failed with status code 404'));
    harnessGateway.getWorkflowRun.mockRejectedValueOnce(new Error('Request failed with status code 404'));
    for (let tick = 0; tick < 3; tick++) await service.reconcileGoverningRun(TENANT, RUN_ID, CONSULTATION);
    expect(aboutRun()).toBe(1);

    await expect(service.reconcileGoverningRun(TENANT, RUN_ID, CONSULTATION)).resolves.toBe('running');
    harnessGateway.getWorkflowRun.mockRejectedValueOnce(new Error('Request failed with status code 404'));
    await service.reconcileGoverningRun(TENANT, RUN_ID, CONSULTATION);
    expect(aboutRun()).toBe(2);
    warn.mockRestore();
  });
});

describe('(b) reconcileOrphanedRuns — boot and sweep tick', () => {
  it('records the terminal ones, re-attaches the running ones, skips runs already watched here', async () => {
    const server = new FakeRedisServer();
    const ended = randomUUID();
    const live = randomUUID();
    const watched = randomUUID();
    const row = (runId: string) => ({ tenantId: TENANT, runId, metaData: { consultationId: CONSULTATION } });
    const { service, hub, runs, workflowRuns } = build(server, {
      upstream: { [ended]: 'FAILED' },
      rows: [row(ended), row(live), row(watched)],
      consultation: () => ({ id: CONSULTATION, tenantId: TENANT, lastActivityAt: new Date(), closedAt: null }),
    });
    service.watch(TENANT, watched);

    const result = await service.reconcileOrphanedRuns();

    expect(result).toEqual({ checked: 2, recorded: 1, reattached: 1 });
    expect(runs.recordRunFinished).toHaveBeenCalledWith(expect.objectContaining({ runId: ended, status: 'FAILED', consultationId: CONSULTATION }));
    expect(service.activeWatchers).toBe(2);
    const query = (workflowRuns.findRunningConsultationRuns.mock.calls as unknown as unknown[][])[0][0] as { triggers: string[]; startedAfter: Date };
    expect(query.triggers).toEqual(['consultation open', 'consultation resume']);
    expect(Date.now() - query.startedAfter.getTime()).toBeGreaterThanOrEqual(7 * 24 * 60 * MIN);
    await service.onModuleDestroy();
    await hub.onModuleDestroy();
  });

  it('is a no-op without the read model wired, and never throws when the query fails', async () => {
    const bare = new WorkflowRunCompletionService({ recordRunFinished: vi.fn() } as never, { run: vi.fn(), set: vi.fn() } as never);
    await expect(bare.reconcileOrphanedRuns()).resolves.toEqual({ checked: 0, recorded: 0, reattached: 0 });

    const { service, workflowRuns } = build(new FakeRedisServer());
    workflowRuns.findRunningConsultationRuns.mockRejectedValueOnce(new Error('db down'));
    await expect(service.reconcileOrphanedRuns()).resolves.toEqual({ checked: 0, recorded: 0, reattached: 0 });
  });
});
