/**
 * TASK-1182 Phase C (C6) — the queue adapter and the worker.
 *
 *  - P-13a: the BullMQ jobId IS the trigger key (no `:`), so a re-delivered trigger is one job.
 *  - P-21: `enqueue` never throws; a Redis failure is `{ queued: false }`.
 *  - P-19: the worker runs in a CLS context pinned to the trigger tenant, as a ROLELESS worker
 *    session attributed to the user who approved / activated.
 *  - P-20: a job with no tenant is refused (the queue retries it rather than dropping it silently).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JobQueue } from '@arcaai/domains';
import { VersionCascadeProcessor, VersionCascadeQueue } from '../version-cascade.processor';
import type { VersionCascadeTrigger } from '../IVersionCascadeQueue';

const trigger: VersionCascadeTrigger = {
  kind: 'prompt-approved',
  tenantId: 'tenant-a',
  templateId: 'tpl-1',
  versionNumber: 7,
  triggeredBy: 'approver-1',
  actor: { type: 'user', id: 'approver-1' },
  verdict: null,
};

describe('VersionCascadeQueue', () => {
  const queue = { add: vi.fn() };
  beforeEach(() => {
    queue.add.mockReset().mockResolvedValue({});
  });

  it('adds ONE job keyed by the trigger, with retries for transient failures', async () => {
    const outcome = await new VersionCascadeQueue(queue as never).enqueue(trigger);
    expect(outcome).toEqual({ queued: true, jobId: 'prompt__tenant-a__tpl-1__v7' });
    expect(queue.add).toHaveBeenCalledWith(
      JobQueue.VersionCascade,
      trigger,
      expect.objectContaining({ jobId: 'prompt__tenant-a__tpl-1__v7', attempts: 3, backoff: { type: 'exponential', delay: 5_000 } }),
    );
    expect(outcome.jobId).not.toContain(':');
  });

  it('never throws: a failed add is reported as not queued', async () => {
    queue.add.mockRejectedValue(new Error('redis down'));
    await expect(new VersionCascadeQueue(queue as never).enqueue(trigger)).resolves.toEqual({ queued: false });
  });
});

describe('VersionCascadeProcessor', () => {
  const store: Record<string, unknown> = {};
  const cls = {
    run: vi.fn(async (fn: () => unknown) => fn()),
    set: vi.fn((k: string, v: unknown) => (store[k] = v)),
    get: vi.fn((k: string) => store[k]),
  };
  const cascade = { run: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(store)) delete store[key];
    cascade.run.mockImplementation(async () => ({
      key: 'k',
      moved: 0,
      held: 0,
      failed: [],
      skippedPinned: 0,
      tenantSeen: store.tenantId,
      user: store.user,
    }));
  });

  it('runs the executor pinned to the trigger tenant, as a roleless worker session for the triggering user', async () => {
    const result = (await new VersionCascadeProcessor(cascade as never, cls as never).process({
      id: 'prompt__tenant-a__tpl-1__v7',
      data: trigger,
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as never)) as Record<string, unknown>;
    expect(cascade.run).toHaveBeenCalledWith(trigger, 'prompt__tenant-a__tpl-1__v7', { finalAttempt: false });
    expect(result.tenantSeen).toBe('tenant-a');
    expect(result.user).toMatchObject({ id: 'approver-1', tenantId: 'tenant-a', roles: [], email: 'version-cascade@system.local' });
  });

  it('P-20 (review C3): on the LAST queue attempt the executor is told so, and reports instead of rethrowing', async () => {
    await new VersionCascadeProcessor(cascade as never, cls as never).process({
      id: 'j',
      data: trigger,
      attemptsMade: 2,
      opts: { attempts: 3 },
    } as never);
    expect(cascade.run).toHaveBeenCalledWith(trigger, 'j', { finalAttempt: true });
  });

  it('refuses a job with no tenant (the queue retries it rather than dropping it)', async () => {
    await expect(
      new VersionCascadeProcessor(cascade as never, cls as never).process({ id: 'j', data: { ...trigger, tenantId: '' } } as never),
    ).rejects.toThrow(/tenant/i);
    expect(cascade.run).not.toHaveBeenCalled();
  });
});
