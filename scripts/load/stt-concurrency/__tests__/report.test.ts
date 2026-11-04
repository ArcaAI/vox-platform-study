import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderMarkdown, summarizeStep } from '../report';
import { createSessionState, runSession, type SessionPlan, type SessionState } from '../session';
import { FakeApi, type FakeBehaviour } from './fake-socket';

const plan = (index: number, count: number): SessionPlan => ({
  index,
  frames: Array.from({ length: count }, () => new Uint8Array(2560)),
  frameMs: 80,
  connectTimeoutMs: 1000,
  readyTimeoutMs: 1000,
  finalizeTimeoutMs: 2000,
  closeTimeoutMs: 500,
});

async function runAll(behaviours: FakeBehaviour[]): Promise<SessionState[]> {
  const api = new FakeApi((index) => behaviours[index] ?? {});
  const signal = new AbortController().signal;
  const results = behaviours.map((_, index) => createSessionState(plan(index, 5)));
  const done = Promise.all(results.map((state, index) => runSession(state, plan(index, 5), api, signal)));
  await vi.runAllTimersAsync();
  await done;
  return results;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('summarizeStep', () => {
  it('reports the session the server dropped as lost, and tallies close codes', async () => {
    const report = summarizeStep(
      3,
      80,
      await runAll([
        {},
        { dropAfterFrames: 2, dropCode: 1011, dropReason: 'overloaded' },
        { createError: Object.assign(new Error('no'), { status: 429 }) },
      ]),
    );
    expect(report.n).toBe(3);
    expect(report.sessionsStarted).toBe(2);
    expect(report.sessionsNotStarted).toBe(1);
    expect(report.sessionsCompleted).toBe(1);
    expect(report.sessionsLost).toBe(1);
    expect(report.lostReasons).toEqual({ 'closed-mid-stream': 1 });
    expect(report.notStartedReasons).toEqual({ 'create-http-429': 1 });
    expect(report.closeCodes).toEqual({ '1000': 1, '1011': 1 });
    expect(report.closeReasons).toEqual({ '1000 Session closed by client': 1, '1011 overloaded': 1 });
    expect(report.sessionsWithEveryFrameAccepted).toBe(1);
  });

  it('pools latency across sessions, and counts error frames by code', async () => {
    const report = summarizeStep(
      2,
      80,
      await runAll([{ finals: [{ endTime: 0.4, delayMs: 100 }] }, { finals: [{ endTime: 0.4, delayMs: 300 }], bridgeErrorFrames: [0, 1] }]),
    );
    expect(report.eouToFinalMs).toEqual({ count: 2, p50: 100, p95: 300, max: 300 });
    expect(report.endOfAudioToLastFinalMs).toEqual({ count: 2, p50: 100, p95: 300, max: 300 });
    expect(report.errorFrames).toEqual({ BRIDGE_ERROR: 2 });
  });

  it('lists every session it could not end, so a run never leaves one open silently', async () => {
    const report = summarizeStep(2, 80, await runAll([{ dropAfterFrames: 1, removeError: new Error('503') }, {}]));
    expect(report.teardownFailures).toEqual(['session-0']);
  });

  it('flags a step whose own pacing fell behind, because it then measured the driver', async () => {
    const results = await runAll([{}]);
    expect(summarizeStep(1, 80, results).driverFellBehind).toBe(false);
    results[0]?.samples.pacingLagMs.push(...Array.from({ length: 100 }, () => 500));
    expect(summarizeStep(1, 80, results).driverFellBehind).toBe(true);
  });
});

describe('renderMarkdown', () => {
  it('gives one row per N with the columns asked for', async () => {
    const low = summarizeStep(1, 80, await runAll([{ finals: [{ endTime: 0.4, delayMs: 100 }] }]));
    const high = summarizeStep(2, 80, await runAll([{}, { dropAfterFrames: 2, dropCode: 1006 }]));
    const lines = renderMarkdown([low, high])
      .split('\n')
      .filter((line) => line.startsWith('|'));
    expect(lines[0]).toMatch(/N \| Started \| Not started \| Lost \|.*Close codes \|.*Error frames/);
    expect(lines).toHaveLength(4);
    expect(lines[2]).toMatch(/^\| 1 \| 1 \| 0 \| 0 \|/);
    expect(lines[3]).toMatch(/^\| 2 \| 2 \| 0 \| 1 \|/);
    expect(lines[3]).toContain('1006×1');
    expect(lines[2]).toContain('100 / 100');
  });

  it('calls out sessions left open', async () => {
    const report = summarizeStep(1, 80, await runAll([{ dropAfterFrames: 1, removeError: new Error('503') }]));
    expect(renderMarkdown([report])).toContain('session-0');
  });
});
