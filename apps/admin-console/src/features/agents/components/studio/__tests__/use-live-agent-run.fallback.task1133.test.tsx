/**
 * TASK-1133 (F-15, F-18) — the status read, not the trace stream, decides that a Live test run is
 * over. The run below finishes on the server while the trace stream is lost, still retrying, or
 * closed without a terminal frame: the run must still settle, with its output (COMPLETED) or its
 * error code and message (FAILED), and the inspector must say so instead of "Not started".
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceEnvelope } from '@/shared/run-inspector';
import { useLiveAgentRun } from '../use-live-agent-run';
import { stubFetch, traceStream, useRunTraceStreamMock, type RecordedCall } from './studio-harness';

vi.mock('@/shared/sandbox/api/use-run-trace-stream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/sandbox/api/use-run-trace-stream')>()),
  useRunTraceStream: (runId: string | null) => useRunTraceStreamMock(runId),
}));

const RUN = '/api/hope/agents/clinic-summarizer/runs/run_1';

/** The gateway: a run that is RUNNING for `runningReads` status reads, then ends as `ended`. */
function gateway(ended: { status: string; error?: { code: string; message: string } | null; durationMs?: number }, runningReads = 1): RecordedCall[] {
  let reads = 0;
  return stubFetch({ active: null, draft: null }, (call) => {
    if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') return Response.json({ runId: 'run_1', status: 'RUNNING', links: {} }, { status: 202 });
    if (call.method === 'POST' && call.path.endsWith('/cancel')) return Response.json({ status: 'CANCELED' });
    if (call.method === 'GET' && call.path === RUN) {
      reads += 1;
      if (reads <= runningReads) return Response.json({ runId: 'run_1', status: 'RUNNING', error: null, durationMs: null });
      return Response.json({ runId: 'run_1', error: null, durationMs: 36_463, ...ended });
    }
    if (call.method === 'GET' && call.path === `${RUN}/result`) return Response.json({ text: 'The visit summary.' });
    return undefined;
  });
}

beforeEach(() => {
  traceStream.reset();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function startRun() {
  const hook = renderHook(() => useLiveAgentRun('clinic-summarizer'));
  let outcome: Promise<unknown> = Promise.resolve();
  await act(async () => {
    outcome = hook.result.current.startLiveRun({ message: 'hi' }, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
  });
  return { ...hook, outcome: outcome as Promise<{ runId: string; status: string; output: unknown; error?: unknown }> };
}

async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('useLiveAgentRun — the status read decides completion (F-15)', () => {
  it('settles from the status read when the trace stream is lost (error)', async () => {
    gateway({ status: 'COMPLETED' });
    const { outcome } = await startRun();
    act(() => traceStream.fail('The trace connection was lost.'));
    await wait(3_100);
    await expect(outcome).resolves.toMatchObject({ runId: 'run_1', status: 'COMPLETED', output: { text: 'The visit summary.' } });
  });

  it('settles when the stream is closed without a terminal frame', async () => {
    gateway({ status: 'COMPLETED' });
    const { outcome } = await startRun();
    act(() => traceStream.setStatus('closed'));
    await wait(3_100);
    await expect(outcome).resolves.toMatchObject({ status: 'COMPLETED', output: { text: 'The visit summary.' } });
  });

  it('settles while the stream is still retrying and has not given up', async () => {
    gateway({ status: 'COMPLETED' });
    const { outcome } = await startRun();
    act(() => traceStream.setStatus('connecting'));
    await wait(6_100);
    await expect(outcome).resolves.toMatchObject({ status: 'COMPLETED', output: { text: 'The visit summary.' } });
  });

  it('settles when the stream never reports anything but a healthy open connection', async () => {
    gateway({ status: 'COMPLETED' });
    const { outcome } = await startRun();
    await wait(6_100);
    await expect(outcome).resolves.toMatchObject({ status: 'COMPLETED' });
  });

  it('Retry after the run ended does not start a second run and the outcome is unchanged', async () => {
    const calls = gateway({ status: 'COMPLETED' });
    const { result, outcome } = await startRun();
    act(() => traceStream.fail('The trace connection was lost.'));
    act(() => result.current.retryStream());
    await wait(6_100);
    await expect(outcome).resolves.toMatchObject({ status: 'COMPLETED', output: { text: 'The visit summary.' } });
    expect(calls.filter((call) => call.method === 'POST' && call.path.endsWith('/runs'))).toHaveLength(1);
  });

  it('a status this console does not know is not an ending: the run stays open until a terminal one', async () => {
    let reads = 0;
    stubFetch({ active: null, draft: null }, (call) => {
      if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') return Response.json({ runId: 'run_1', status: 'RUNNING', links: {} }, { status: 202 });
      if (call.method === 'GET' && call.path === RUN) {
        reads += 1;
        return Response.json({ runId: 'run_1', status: reads < 3 ? 'QUEUED' : 'COMPLETED', error: null, durationMs: 10 });
      }
      if (call.method === 'GET' && call.path === `${RUN}/result`) return Response.json({ text: 'ok' });
      return undefined;
    });
    const { outcome } = await startRun();
    act(() => traceStream.fail('The trace connection was lost.'));
    await wait(1_600);
    expect(reads).toBeLessThan(3);
    await wait(3_100);
    await expect(outcome).resolves.toMatchObject({ status: 'COMPLETED', output: { text: 'ok' } });
  });

  it('the inspector says Completed (not Not started) when the stream delivered no event', async () => {
    gateway({ status: 'COMPLETED' });
    const { result, outcome } = await startRun();
    act(() => traceStream.fail('The trace connection was lost.'));
    expect(result.current.trace?.status).toBe('idle');
    await wait(3_100);
    await outcome;
    expect(result.current.trace).toMatchObject({ runId: 'run_1', status: 'completed', durationMs: 36_463 });
  });
});

describe('useLiveAgentRun — a failed run carries its error (F-18)', () => {
  it('resolves FAILED with the gateway code and fixed message', async () => {
    gateway({ status: 'FAILED', error: { code: 'INPUT_INVALID', message: 'The run input does not match its schema.' } });
    const { result, outcome } = await startRun();
    act(() => traceStream.fail('The trace connection was lost.'));
    await wait(3_100);
    await expect(outcome).resolves.toMatchObject({ status: 'FAILED', output: null, error: { code: 'INPUT_INVALID', message: 'The run input does not match its schema.' } });
    expect(result.current.trace).toMatchObject({ status: 'failed', error: { code: 'INPUT_INVALID' } });
  });
});

const startedEvent = (runId = 'run_1'): TraceEnvelope => ({ seq: 1, runId, type: 'run.started', ts: '2026-11-02T10:00:00.000Z', data: { kind: 'agent', slug: 'clinic-summarizer', mode: 'test' } });

describe('useLiveAgentRun — a trace that delivered events and was then lost', () => {
  it('a COMPLETED status read ends a trace stuck at "running" (events > 0, no terminal frame)', async () => {
    gateway({ status: 'COMPLETED' });
    const { result, outcome } = await startRun();
    act(() => traceStream.push(startedEvent()));
    expect(result.current.trace?.status).toBe('running');
    act(() => traceStream.fail('The trace connection was lost.'));
    await wait(3_100);
    await outcome;
    expect(result.current.trace).toMatchObject({ runId: 'run_1', status: 'completed', durationMs: 36_463 });
  });

  it('a FAILED status read puts the error on the partial trace', async () => {
    gateway({ status: 'FAILED', error: { code: 'INPUT_INVALID', message: 'The run input does not match its schema.' } });
    const { result, outcome } = await startRun();
    act(() => traceStream.push(startedEvent()));
    act(() => traceStream.fail('The trace connection was lost.'));
    await wait(3_100);
    await outcome;
    expect(result.current.trace).toMatchObject({ status: 'failed', error: { code: 'INPUT_INVALID' } });
  });
});

describe('useLiveAgentRun — lifecycle', () => {
  it('stops polling the status read once unmounted', async () => {
    const calls = gateway({ status: 'COMPLETED' }, 100);
    const { unmount } = await startRun();
    act(() => traceStream.fail('The trace connection was lost.'));
    await wait(3_100);
    const reads = () => calls.filter((call) => call.method === 'GET' && call.path === RUN).length;
    const before = reads();
    expect(before).toBeGreaterThan(0);
    unmount();
    await wait(10_000);
    expect(reads()).toBe(before);
  });

  it('a superseded run is cancelled and its status read never overwrites the newer run', async () => {
    let started = 0;
    const calls = stubFetch({ active: null, draft: null }, (call) => {
      if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') {
        started += 1;
        return Response.json({ runId: `run_${started}`, status: 'RUNNING', links: {} }, { status: 202 });
      }
      if (call.method === 'POST' && call.path.endsWith('/cancel')) return Response.json({ status: 'CANCELED' });
      if (call.method === 'GET' && call.path === '/api/hope/agents/clinic-summarizer/runs/run_1') return Response.json({ runId: 'run_1', status: 'FAILED', error: { code: 'OLD', message: 'old run' }, durationMs: 5 });
      if (call.method === 'GET' && call.path === '/api/hope/agents/clinic-summarizer/runs/run_2') return Response.json({ runId: 'run_2', status: 'RUNNING', error: null, durationMs: null });
      return undefined;
    });
    const hook = renderHook(() => useLiveAgentRun('clinic-summarizer'));
    let first: Promise<{ status: string }> = Promise.resolve({ status: '' });
    await act(async () => {
      first = hook.result.current.startLiveRun({ message: 'one' }, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      void hook.result.current.startLiveRun({ message: 'two' }, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
    });
    await expect(first).resolves.toMatchObject({ status: 'CANCELLED' });
    expect(calls.some((call) => call.method === 'POST' && call.path.endsWith('/run_1/cancel'))).toBe(true);
    await wait(6_100);
    expect(hook.result.current.runId).toBe('run_2');
    expect(hook.result.current.trace).toMatchObject({ runId: 'run_2', status: 'idle' });
  });
});
