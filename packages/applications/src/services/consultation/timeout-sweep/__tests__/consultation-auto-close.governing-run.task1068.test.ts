/**
 * TASK-1068 — auto-close reconciles the governing run BEFORE closing, so a closed consultation does
 * not keep reporting a run that ended while nobody was watching; and every sweep tick re-checks the
 * consultation runs that lost their watcher (an API restart, a watcher past its deadline).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationTimeoutSweepService } from '../consultation-timeout-sweep.service';
import {
  CONSULTATION_AUTO_CLOSE_DEFAULT,
  CONSULTATION_AUTO_CLOSE_KEY,
} from '../../../settings-registry/descriptors/consultation-lifecycle.descriptors';

vi.mock('cron', () => ({
  CronJob: class {
    start = vi.fn();
    stop = vi.fn();
  },
}));

const NOW = new Date('2026-10-14T10:00:00Z');
const RUN_ID = '01a08a8d-65fb-742b-824e-1c94af99e898';
const governed = (runStatus?: string) => ({
  governingEngine: { engine: 'tenant-workflow', workflowRunId: RUN_ID, workflowDefinitionSlug: 'wf', ...(runStatus ? { runStatus } : {}) },
});

interface Row {
  id: string;
  tenantId: string;
  status: string;
  lastActivityAt: Date;
  metadata: unknown;
}
const row = (id: string, metadata: unknown): Row => ({
  id,
  tenantId: 't1',
  status: 'STOPPED',
  lastActivityAt: new Date(NOW.getTime() - 800 * 60_000),
  metadata,
});

function build(eligible: Row[], port?: Record<string, unknown>) {
  const order: string[] = [];
  const repo = {
    findAutoCloseEligible: vi.fn(async (_cutoff: Date, o: { after?: unknown } = {}) => (o.after ? [] : eligible)),
    findAutoCloseTenantIds: vi.fn(async () => ['t1']),
    findStaleRecording: vi.fn().mockResolvedValue([]),
  };
  const cls = { run: vi.fn(async (fn: () => Promise<void>) => fn()), set: vi.fn() };
  const appSettings = { getValueWithDefault: vi.fn((_k: string, d: unknown) => d) };
  const lifecycle = {
    close: vi.fn(async (id: string) => {
      order.push(`close:${id}`);
      return {};
    }),
    pause: vi.fn(),
  };
  const effective = {
    resolveEffective: vi.fn(async (key: string) => ({ value: key === CONSULTATION_AUTO_CLOSE_KEY ? CONSULTATION_AUTO_CLOSE_DEFAULT : 'UTC' })),
  };
  const svc = new ConsultationTimeoutSweepService(
    repo as never,
    cls as never,
    appSettings as never,
    { getCronJob: vi.fn(), addCronJob: vi.fn(), deleteCronJob: vi.fn() } as never,
    lifecycle as never,
    effective as never,
    port as never,
  );
  return { svc, lifecycle, order };
}

describe('auto-close reconciles the governing run first (TASK-1068)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('asks the watcher to reconcile a RUNNING governing run, then closes', async () => {
    const order: string[] = [];
    const port = {
      watch: vi.fn(),
      reconcileGoverningRun: vi.fn(async (tenantId: string, runId: string, consultationId: string) => {
        order.push(`reconcile:${tenantId}:${runId}:${consultationId}`);
        return 'terminal';
      }),
    };
    const built = build([row('c1', governed())], port);
    built.lifecycle.close.mockImplementation(async (id: string) => {
      order.push(`close:${id}`);
      return {};
    });

    const result = await built.svc.sweepAutoClose();

    expect(result.closed).toBe(1);
    expect(order).toEqual([`reconcile:t1:${RUN_ID}:c1`, 'close:c1']);
  });

  it('does not reconcile an ungoverned consultation or a run whose outcome is already stamped', async () => {
    const port = { watch: vi.fn(), reconcileGoverningRun: vi.fn() };
    const { svc, lifecycle } = build([row('plain', null), row('done', governed('COMPLETED'))], port);

    await svc.sweepAutoClose();

    expect(port.reconcileGoverningRun).not.toHaveBeenCalled();
    expect(lifecycle.close).toHaveBeenCalledTimes(2);
  });

  it('a reconcile failure never blocks the close', async () => {
    const port = { watch: vi.fn(), reconcileGoverningRun: vi.fn().mockRejectedValue(new Error('harness down')) };
    const { svc, lifecycle } = build([row('c1', governed())], port);

    const result = await svc.sweepAutoClose();

    expect(lifecycle.close).toHaveBeenCalledWith('c1', { auto: true });
    expect(result).toEqual({ eligible: 1, closed: 1, failed: 0 });
  });

  it('works with no watcher wired at all', async () => {
    const { svc, lifecycle } = build([row('c1', governed())]);
    await svc.sweepAutoClose();
    expect(lifecycle.close).toHaveBeenCalledTimes(1);
  });

  it('each scheduled tick also reconciles the runs that lost their watcher', async () => {
    const port = { watch: vi.fn(), reconcileOrphanedRuns: vi.fn().mockResolvedValue({ checked: 2, recorded: 1, reattached: 1 }) };
    const { svc } = build([], port);

    await svc.handleScheduledSweep();

    expect(port.reconcileOrphanedRuns).toHaveBeenCalledTimes(1);
  });

  it('a failing reconcile leg does not stop the tick', async () => {
    const port = { watch: vi.fn(), reconcileOrphanedRuns: vi.fn().mockRejectedValue(new Error('db down')) };
    const { svc } = build([], port);
    await expect(svc.handleScheduledSweep()).resolves.toBeUndefined();
  });
});
