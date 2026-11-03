/**
 * TASK-1143 AC-15, OD-7 — the live transcript: finalized segments in order, resuming after the last one
 * held, and an end the browser must not reconnect from.
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLiveTranscript } from '../use-live-transcript';
import { FakeEventSource } from './fake-event-source';

let scopes: string[] = [];

function segment(idx: number, overrides: Record<string, unknown> = {}) {
  return { type: 'segment', id: `seg-${idx}`, idx, encounterSeq: 1, offsetMs: idx * 1000, durationMs: 900, speaker: 'Doctor', text: `line ${idx}`, ...overrides };
}

beforeEach(() => {
  scopes = [];
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: unknown, init?: RequestInit) => {
      scopes.push((JSON.parse(String(init?.body)) as { scope: string }).scope);
      return Response.json({ ticket: `tkt-${scopes.length}`, expiresAt: 1, scope: 'x' });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function connected(active = true) {
  const hook = renderHook((props: { active: boolean }) => useLiveTranscript({ consultationId: 'c-1', active: props.active }), { initialProps: { active } });
  await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
  act(() => FakeEventSource.last().open());
  return hook;
}

const send = (frame: unknown) => act(() => FakeEventSource.last().send(frame));

describe('useLiveTranscript', () => {
  it('opens with a per-consultation ticket on the admin route, from the start', async () => {
    await connected();
    expect(scopes).toEqual(['consultation_live_transcript:c-1']);
    const source = FakeEventSource.last();
    expect(new URL(source.url).pathname).toBe('/api/v1/admin/consultations/c-1/transcript/live');
    expect(source.query('afterSeq')).toBeNull();
  });

  it('opens nothing until asked', async () => {
    renderHook(() => useLiveTranscript({ consultationId: 'c-1', active: false }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(scopes).toHaveLength(0);
  });

  it('appends segments in order, tolerates a skipped idx and ignores a repeat and a heartbeat', async () => {
    const { result } = await connected();
    send(segment(1));
    send(segment(2));
    send(segment(2));
    send(segment(5));
    send({ type: 'heartbeat', ts: 'x' });
    expect(result.current.segments.map((line) => line.idx)).toEqual([1, 2, 5]);
    expect(result.current.status).toBe('open');
  });

  it('leaves out the suppressed copy of a line another microphone heard, but still moves past it', async () => {
    const { result } = await connected();
    send(segment(1));
    send(segment(2, { crossMicDuplicate: true }));
    expect(result.current.segments.map((line) => line.idx)).toEqual([1]);

    const first = FakeEventSource.last();
    act(() => first.fail());
    await waitFor(() => expect(FakeEventSource.last()).not.toBe(first), { timeout: 3000 });
    expect(FakeEventSource.last().query('afterSeq')).toBe('2');
  });

  it('reconnects with a NEW ticket and the last idx, and keeps what it holds', async () => {
    const { result } = await connected();
    send(segment(7));
    const first = FakeEventSource.last();
    act(() => first.fail());
    expect(first.closed).toBe(true);
    expect(result.current.status).toBe('reconnecting');
    await waitFor(() => expect(FakeEventSource.last()).not.toBe(first), { timeout: 3000 });
    expect(scopes).toHaveLength(2);
    expect(FakeEventSource.last().query('ticket')).toBe('tkt-2');
    expect(FakeEventSource.last().query('afterSeq')).toBe('7');
    expect(result.current.segments).toHaveLength(1);
  });

  it.each([
    ['stopped', 'STOPPED'],
    ['terminal', null],
    ['not_recording', 'OPEN'],
  ])('a closed frame (%s) ends it for good: the source closes and nothing reconnects', async (reason, status) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = await connected();
    send(segment(1));
    const source = FakeEventSource.last();
    send({ type: 'closed', reason, status, lastSeq: 1, at: 'x' });
    expect(source.closed).toBe(true);
    expect(result.current).toMatchObject({ status: 'closed', closedReason: reason });
    expect(result.current.segments).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('a new recording opens a new stream after the last idx', async () => {
    const { result, rerender } = await connected();
    send(segment(4));
    send({ type: 'closed', reason: 'stopped', status: 'STOPPED', lastSeq: 4, at: 'x' });
    rerender({ active: false });
    expect(FakeEventSource.instances).toHaveLength(1);

    rerender({ active: true });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(FakeEventSource.last().query('afterSeq')).toBe('4');
    act(() => FakeEventSource.last().open());
    expect(result.current).toMatchObject({ status: 'open', closedReason: null });
  });

  it('gives up after its budget, and Try again opens a new stream', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = await connected();
    for (let drop = 0; drop < 6; drop += 1) {
      act(() => FakeEventSource.last().fail());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
    }
    expect(result.current.status).toBe('lost');
    const opened = FakeEventSource.instances.length;
    act(() => result.current.tryAgain());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(FakeEventSource.instances.length).toBe(opened + 1);
  });

  it('a lost stream comes back when the network does, after the last segment it holds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = await connected();
    send(segment(3));
    for (let drop = 0; drop < 6; drop += 1) {
      act(() => FakeEventSource.last().fail());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
    }
    expect(result.current.status).toBe('lost');
    const opened = FakeEventSource.instances.length;
    const tickets = scopes.length;

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(FakeEventSource.instances).toHaveLength(opened + 1);
    expect(scopes).toHaveLength(tickets + 1);
    expect(FakeEventSource.last().query('afterSeq')).toBe('3');
    act(() => FakeEventSource.last().open());
    expect(result.current.status).toBe('open');
  });

  it('a stream the server ended stays ended when the network comes back', async () => {
    await connected();
    send({ type: 'closed', reason: 'stopped', status: 'STOPPED', lastSeq: 4, at: 'x' });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('closes on unmount', async () => {
    const { unmount } = await connected();
    const source = FakeEventSource.last();
    unmount();
    expect(source.closed).toBe(true);
  });
});
