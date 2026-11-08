/**
 * TASK-1166 AC-D7 — the sweep is registered with the existing scheduler (`SchedulerRegistry`), its
 * interval and on/off state come from settings, and it follows a settings change without a restart.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderHealthScheduler, PROVIDER_HEALTH_JOB_NAME } from '../provider-health.scheduler';

function setup(config: { enabled: boolean; intervalSeconds: number }) {
  const state = { config };
  const intervals = new Map<string, NodeJS.Timeout>();
  const registry = {
    addInterval: vi.fn((name: string, handle: NodeJS.Timeout) => intervals.set(name, handle)),
    deleteInterval: vi.fn((name: string) => {
      clearInterval(intervals.get(name));
      intervals.delete(name);
    }),
    doesExist: vi.fn((_type: string, name: string) => intervals.has(name)),
  };
  const sweep = vi.fn(async () => ({ probed: 0 }));
  const service = { getConfig: () => state.config, runSweep: sweep };
  const scheduler = new ProviderHealthScheduler(registry as any, service as any);
  return { scheduler, registry, sweep, state, intervals };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
});

describe('ProviderHealthScheduler', () => {
  it('registers one interval named for the job, at the configured number of seconds', async () => {
    const { scheduler, registry, sweep } = setup({ enabled: true, intervalSeconds: 120 });
    scheduler.onModuleInit();

    expect(registry.addInterval).toHaveBeenCalledWith(PROVIDER_HEALTH_JOB_NAME, expect.anything());
    await vi.advanceTimersByTimeAsync(119_000);
    expect(sweep).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sweep).toHaveBeenCalledTimes(1);
    scheduler.onModuleDestroy();
  });

  it('registers nothing while the sweep is switched off', async () => {
    const { scheduler, registry, sweep } = setup({ enabled: false, intervalSeconds: 60 });
    scheduler.onModuleInit();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(registry.addInterval).not.toHaveBeenCalled();
    expect(sweep).not.toHaveBeenCalled();
  });

  it('re-registers when a settings refresh changes the interval, and removes it when switched off', async () => {
    const { scheduler, registry, sweep, state } = setup({ enabled: true, intervalSeconds: 60 });
    scheduler.onModuleInit();

    state.config = { enabled: true, intervalSeconds: 300 };
    scheduler.onSettingsRefreshed();
    expect(registry.deleteInterval).toHaveBeenCalledTimes(1);
    expect(registry.addInterval).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(sweep).not.toHaveBeenCalled();

    state.config = { enabled: false, intervalSeconds: 300 };
    scheduler.onSettingsRefreshed();
    expect(registry.deleteInterval).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(sweep).not.toHaveBeenCalled();
  });

  it('a refresh that changes nothing leaves the running interval alone', () => {
    const { scheduler, registry } = setup({ enabled: true, intervalSeconds: 60 });
    scheduler.onModuleInit();
    scheduler.onSettingsRefreshed();
    expect(registry.addInterval).toHaveBeenCalledTimes(1);
    expect(registry.deleteInterval).not.toHaveBeenCalled();
    scheduler.onModuleDestroy();
  });

  it('does not start a sweep while the previous one is still running', async () => {
    const { scheduler, sweep } = setup({ enabled: true, intervalSeconds: 10 });
    let release!: () => void;
    sweep.mockImplementationOnce(() => new Promise<any>((resolve) => (release = () => resolve({ probed: 0 }))));
    scheduler.onModuleInit();

    await vi.advanceTimersByTimeAsync(30_000);
    expect(sweep).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sweep).toHaveBeenCalledTimes(2);
    scheduler.onModuleDestroy();
  });

  it('a sweep that throws is logged and the next tick still runs', async () => {
    const { scheduler, sweep } = setup({ enabled: true, intervalSeconds: 10 });
    sweep.mockRejectedValueOnce(new Error('boom'));
    scheduler.onModuleInit();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sweep).toHaveBeenCalledTimes(2);
    scheduler.onModuleDestroy();
  });
});
