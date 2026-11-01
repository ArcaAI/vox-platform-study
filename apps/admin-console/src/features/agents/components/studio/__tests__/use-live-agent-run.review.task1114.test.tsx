/**
 * TASK-1114 review fixes on the Live transport (`useLiveAgentRun`): a stream that gave up is a
 * CLOSED connection with its error and a retry, never "live" (U-6); a run superseded by a newer
 * one is cancelled on the gateway too, not only resolved locally (C-7).
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLiveAgentRun } from '../use-live-agent-run';
import { stubFetch, traceStream, useRunTraceStreamMock } from './studio-harness';

vi.mock('@/shared/sandbox/api/use-run-trace-stream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/sandbox/api/use-run-trace-stream')>()),
  useRunTraceStream: (runId: string | null) => useRunTraceStreamMock(runId),
}));

beforeEach(() => traceStream.reset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function runsFetch() {
  let started = 0;
  return stubFetch({ active: null, draft: null }, (call) => {
    if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') {
      started += 1;
      return Response.json({ runId: `run_${started}`, status: 'RUNNING', links: {} }, { status: 202 });
    }
    if (call.method === 'POST' && call.path.endsWith('/cancel')) return Response.json({ status: 'CANCELED' });
    if (call.path.includes('/runs/run_') && call.method === 'GET') return Response.json({ runId: 'x', status: 'RUNNING' });
    return undefined;
  });
}

describe('useLiveAgentRun — review fixes', () => {
  it('a stream error is a closed connection with its message and a retry (U-6)', async () => {
    runsFetch();
    const { result } = renderHook(() => useLiveAgentRun('clinic-summarizer'));
    act(() => void result.current.startLiveRun({ message: 'hi' }, new AbortController().signal));
    await waitFor(() => expect(result.current.runId).toBe('run_1'));
    expect(result.current.connection).toBe('live');
    act(() => traceStream.fail('The trace connection was lost.'));
    expect(result.current.connection).toBe('closed');
    expect(result.current.streamError).toBe('The trace connection was lost.');
    result.current.retryStream();
    expect(traceStream.reconnect).toHaveBeenCalledTimes(1);
  });

  it('a superseded run is cancelled on the gateway and resolves CANCELLED (C-7)', async () => {
    const calls = runsFetch();
    const { result } = renderHook(() => useLiveAgentRun('clinic-summarizer'));
    let first: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.startLiveRun({ message: 'one' }, new AbortController().signal);
    });
    await waitFor(() => expect(result.current.runId).toBe('run_1'));
    act(() => void result.current.startLiveRun({ message: 'two' }, new AbortController().signal));
    await waitFor(() => expect(result.current.runId).toBe('run_2'));
    await expect(first).resolves.toMatchObject({ runId: 'run_1', status: 'CANCELLED' });
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs/run_1/cancel')).toBe(true));
    expect(calls.some((call) => call.path.endsWith('/runs/run_2/cancel'))).toBe(false);
  });
});
