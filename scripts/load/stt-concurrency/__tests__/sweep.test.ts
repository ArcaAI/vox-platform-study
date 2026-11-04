import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSweep, type SweepConfig } from '../sweep';
import { FakeApi } from './fake-socket';

const libraries = [Array.from({ length: 1000 }, () => new Uint8Array(2560))];

function config(overrides: Partial<SweepConfig> = {}): SweepConfig {
  return {
    steps: [1, 2, 3],
    durationSec: 0.4,
    frameMs: 80,
    staggerMs: 100,
    cooldownMs: 1000,
    maxWallMs: 3_600_000,
    connectTimeoutMs: 1000,
    readyTimeoutMs: 1000,
    finalizeTimeoutMs: 2000,
    closeTimeoutMs: 500,
    teardownBudgetMs: 10_000,
    libraries,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('runSweep', () => {
  it('runs one N at a time and never overlaps two steps', async () => {
    const api = new FakeApi();
    const liveWhenOpened: number[] = [];
    const open = api.open.bind(api);
    api.open = async (index) => {
      liveWhenOpened.push(api.sockets.filter((socket) => !socket.ended).length);
      return open(index);
    };
    const onStep = vi.fn(async () => undefined);
    const done = runSweep(config(), api, new AbortController(), onStep);
    await vi.runAllTimersAsync();
    const result = await done;
    expect(result.steps.map((s) => s.n)).toEqual([1, 2, 3]);
    expect(result.stoppedBy).toBeNull();
    expect(liveWhenOpened).toEqual([0, 0, 1, 0, 1, 2]);
    expect(onStep).toHaveBeenCalledTimes(3);
  });

  it('staggers starts by the argument', async () => {
    const opened: number[] = [];
    const api = new FakeApi();
    const open = api.open.bind(api);
    api.open = async (index) => {
      opened.push(performance.now());
      return open(index);
    };
    const start = performance.now();
    const done = runSweep(config({ steps: [3] }), api, new AbortController(), async () => undefined);
    await vi.runAllTimersAsync();
    await done;
    expect(opened.map((at) => at - start)).toEqual([0, 100, 200]);
  });

  it('applies the hard wall-clock limit: every session is ended and no further step runs', async () => {
    const api = new FakeApi();
    const done = runSweep(config({ steps: [2, 4], durationSec: 600, maxWallMs: 5000 }), api, new AbortController(), async () => undefined);
    await vi.runAllTimersAsync();
    const result = await done;
    expect(result.stoppedBy).toBe('hard-limit');
    expect(result.steps.map((s) => s.n)).toEqual([2]);
    expect(result.steps[0]?.sessionsAborted).toBe(2);
    expect(api.sockets.every((socket) => socket.ended)).toBe(true);
    expect(api.removed.sort()).toEqual(['session-0', 'session-1']);
  });

  it('on Ctrl-C ends every open session, and reports what it got', async () => {
    const controller = new AbortController();
    const api = new FakeApi();
    const done = runSweep(config({ steps: [3, 5], durationSec: 600 }), api, controller, async () => undefined);
    await vi.advanceTimersByTimeAsync(3000);
    controller.abort('interrupted');
    await vi.runAllTimersAsync();
    const result = await done;
    expect(result.stoppedBy).toBe('interrupted');
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.sessionsAborted).toBe(3);
    expect(api.sockets).toHaveLength(3);
    expect(api.sockets.every((socket) => socket.ended && socket.closeCalls > 0)).toBe(true);
    expect(api.removed).toHaveLength(3);
  });

  it('does not start the sessions a stagger had not reached yet', async () => {
    const controller = new AbortController();
    const api = new FakeApi();
    const done = runSweep(config({ steps: [5], staggerMs: 1000, durationSec: 600 }), api, controller, async () => undefined);
    await vi.advanceTimersByTimeAsync(1500);
    controller.abort('interrupted');
    await vi.runAllTimersAsync();
    const result = await done;
    expect(api.opened).toEqual([0, 1]);
    expect(result.steps[0]?.sessionsNotStarted).toBe(3);
  });

  it('gives teardown a budget and names what did not finish in it', async () => {
    const controller = new AbortController();
    const api = new FakeApi();
    api.remove = () => new Promise(() => undefined);
    const done = runSweep(config({ steps: [2], durationSec: 600, teardownBudgetMs: 2000 }), api, controller, async () => undefined);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort('interrupted');
    await vi.advanceTimersByTimeAsync(5000);
    const result = await done;
    expect(result.steps[0]?.teardownFailures.sort()).toEqual(['session-0', 'session-1']);
  });

  it('leaves the hard limit disarmed once the sweep is over', async () => {
    const done = runSweep(config({ steps: [1] }), new FakeApi(), new AbortController(), async () => undefined);
    await vi.runAllTimersAsync();
    await done;
    expect(vi.getTimerCount()).toBe(0);
  });
});
