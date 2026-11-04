/**
 * TASK-1143 AC-2, AC-5, AC-6 — the live hook against the real reducer and stream client: fetch and
 * EventSource are the only stubs.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsultationLiveFrame, ConsultationLiveList, ConsultationLiveSession } from '@arcaai/types';
import { createTestQueryClient } from '@/test/render';
import { useLiveMonitor } from '../use-live-monitor';
import { FakeEventSource } from './fake-event-source';

const T0 = '2026-11-04T10:00:00.000Z';

function session(overrides: Partial<ConsultationLiveSession> = {}): ConsultationLiveSession {
  return {
    id: 'c-1',
    patientId: 'pt_44s1x9abc',
    doctorId: 'd-1',
    doctor: null,
    departmentId: null,
    department: null,
    status: 'RECORDING',
    processing: 'IDLE',
    processingReason: null,
    encounterCount: 1,
    currentEncounterSeq: 1,
    version: 5,
    stateSince: T0,
    lastSegmentAt: T0,
    governingRunStatus: null,
    autoCloseAt: null,
    ...overrides,
  };
}

function frame(overrides: Partial<ConsultationLiveFrame> = {}): ConsultationLiveFrame {
  return {
    type: 'paused',
    consultationId: 'c-1',
    status: 'PAUSED',
    processing: 'IDLE',
    processingReason: null,
    closedReason: null,
    encounterSeq: 1,
    version: 6,
    at: '2026-11-04T10:01:00.000Z',
    seq: 11,
    ...overrides,
  };
}

const listOf = (sessions: ConsultationLiveSession[], seq = 10): ConsultationLiveList => ({
  sessions,
  total: sessions.length,
  truncated: false,
  seq,
  silentAfterMs: 180_000,
});

let reads: ConsultationLiveList[];
let readCalls: number;
let ticketScopes: string[];
let listResponse: (() => Response) | null;

beforeEach(() => {
  reads = [listOf([session()])];
  readCalls = 0;
  ticketScopes = [];
  listResponse = null;
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/auth/stream-ticket')) {
        ticketScopes.push((JSON.parse(String(init?.body)) as { scope: string }).scope);
        return Response.json({ ticket: `tkt-${ticketScopes.length}`, expiresAt: 1, scope: 'x' });
      }
      if (url.includes('admin/consultations/live')) {
        readCalls += 1;
        if (listResponse) return listResponse();
        return Response.json(reads[Math.min(readCalls - 1, reads.length - 1)]);
      }
      return Response.json({ message: `unexpected ${url}` }, { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(props: { tenantId: string | null; focusId?: string; enabled?: boolean } = { tenantId: 't-1' }) {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook((current: typeof props) => useLiveMonitor(current), { wrapper, initialProps: props });
}

async function connected(props?: Parameters<typeof setup>[0]) {
  const hook = setup(props);
  await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
  act(() => FakeEventSource.last().open());
  return hook;
}

const send = (data: unknown) => act(() => FakeEventSource.last().send(data));

describe('useLiveMonitor', () => {
  it('reads the list, then follows on from its seq with a ticket for the working tenant', async () => {
    const { result } = await connected();
    expect(result.current.rows.map((row) => row.id)).toEqual(['c-1']);
    expect(ticketScopes).toEqual(['consultation_live:t-1']);
    expect(FakeEventSource.last().query('since')).toBe('10');
    expect(result.current.connection).toMatchObject({ status: 'open', staleSince: null });
  });

  it('updates a row from a frame with no read and no poll', async () => {
    const { result } = await connected();
    send(frame());
    expect(result.current.rows[0]?.status).toBe('PAUSED');
    expect(result.current.feed[0]?.text).toBe('Recording paused');
    expect(readCalls).toBe(1);
  });

  it('ignores a heartbeat and anything unreadable', async () => {
    const { result } = await connected();
    send({ type: 'heartbeat', ts: T0 });
    act(() => FakeEventSource.last().onmessage?.({ data: 'not json' } as MessageEvent));
    expect(result.current.seq).toBe(10);
  });

  it('a heartbeat ahead of the client re-reads the list', async () => {
    reads = [listOf([session()]), listOf([session({ status: 'STOPPED', version: 9 })], 14)];
    const { result } = await connected();
    send({ type: 'heartbeat', seq: 14, at: T0 });
    await waitFor(() => expect(result.current.rows[0]?.status).toBe('STOPPED'));
    expect(readCalls).toBe(2);
    expect(result.current.seq).toBe(14);
  });

  it('a heartbeat at the head reads nothing', async () => {
    const { result } = await connected();
    send({ type: 'heartbeat', seq: 10, at: T0 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(readCalls).toBe(1);
    expect(result.current.readWanted).toBe(false);
  });

  it('a heartbeat behind the client is a restart: it re-reads the list and takes the new numbers', async () => {
    reads = [listOf([session()], 900), listOf([session({ status: 'STOPPED', version: 9 })], 3)];
    const { result } = await connected();
    send({ type: 'heartbeat', seq: 3, at: T0 });
    await waitFor(() => expect(result.current.rows[0]?.status).toBe('STOPPED'));
    expect(result.current.seq).toBe(3);
    send(frame({ seq: 4, version: 10, type: 'started', status: 'RECORDING' }));
    expect(result.current.rows[0]?.status).toBe('RECORDING');
    expect(result.current.seq).toBe(4);
  });

  it('takes a governing run frame from the stream', async () => {
    const { result } = await connected();
    send({ type: 'governing_run', consultationId: 'c-1', governingRunStatus: 'FAILED', at: T0, seq: 11 });
    expect(result.current.rows[0]?.governingRunStatus).toBe('FAILED');
    expect(result.current.feed[0]?.text).toBe('Workflow failed');
    expect(readCalls).toBe(1);
  });

  it('takes only `at` from an activity frame, whatever state it carries', async () => {
    const { result } = await connected();
    send(frame({ type: 'activity', status: 'STOPPED', processing: 'FAILED', at: '2026-11-04T10:05:00.000Z' }));
    expect(result.current.rows[0]).toMatchObject({ status: 'RECORDING', processing: 'IDLE', lastSegmentAt: '2026-11-04T10:05:00.000Z' });
  });

  it('reconnects with a fresh ticket and the last seq it received, and says how old its data is', async () => {
    const { result } = await connected();
    send(frame());
    const first = FakeEventSource.last();
    const before = Date.now();
    act(() => first.fail());
    expect(result.current.connection.status).toBe('reconnecting');
    expect(result.current.connection.attempt).toBe(1);
    expect(result.current.connection.staleSince).toBeGreaterThanOrEqual(before);

    await waitFor(() => expect(FakeEventSource.last()).not.toBe(first), { timeout: 3000 });
    expect(ticketScopes).toHaveLength(2);
    expect(FakeEventSource.last().query('ticket')).toBe('tkt-2');
    expect(FakeEventSource.last().query('since')).toBe('11');
    act(() => FakeEventSource.last().open());
    expect(result.current.connection).toMatchObject({ status: 'open', attempt: 1, staleSince: null });
  });

  it('applies what the reconnect replays', async () => {
    const { result } = await connected();
    const first = FakeEventSource.last();
    act(() => first.fail());
    await waitFor(() => expect(FakeEventSource.last()).not.toBe(first), { timeout: 3000 });
    send(frame({ seq: 11 }));
    send(frame({ type: 'stopped', status: 'STOPPED', version: 7, seq: 12 }));
    expect(result.current.rows[0]?.status).toBe('STOPPED');
    expect(readCalls).toBe(1);
  });

  it('re-reads the list on a resync and continues from the new read', async () => {
    reads = [listOf([session()]), listOf([session({ status: 'STOPPED', version: 9 })], 500)];
    const { result } = await connected();
    send({ type: 'resync', seq: 490, at: T0 });
    await waitFor(() => expect(result.current.rows[0]?.status).toBe('STOPPED'));
    expect(readCalls).toBe(2);
    expect(result.current.seq).toBe(500);
  });

  it('re-reads the list on a gap in seq', async () => {
    reads = [listOf([session()]), listOf([session()], 20)];
    await connected();
    send(frame({ seq: 15 }));
    await waitFor(() => expect(readCalls).toBe(2));
  });

  it('re-reads the list for a consultation it has no row for', async () => {
    reads = [listOf([session()]), listOf([session(), session({ id: 'c-new', status: 'OPEN' })], 11)];
    const { result } = await connected();
    send(frame({ type: 'opened', consultationId: 'c-new', status: 'OPEN' }));
    await waitFor(() => expect(result.current.rows.map((row) => row.id)).toContain('c-new'));
    expect(readCalls).toBe(2);
    expect(result.current.feed[0]).toMatchObject({ consultationId: 'c-new', text: 'Consultation opened' });
  });

  it('holds frames during a pause and does not read until resume, then applies them in order', async () => {
    reads = [listOf([session()]), listOf([session({ status: 'STOPPED', version: 9 })], 30)];
    const { result } = await connected();
    act(() => result.current.pause());
    send(frame({ seq: 11 }));
    send(frame({ type: 'started', status: 'RECORDING', version: 7, seq: 12 }));
    expect(result.current.rows[0]).toMatchObject({ status: 'RECORDING', version: 5 });
    expect(result.current.waiting).toBe(2);

    act(() => result.current.resume());
    expect(result.current.rows[0]).toMatchObject({ status: 'RECORDING', version: 7 });
    expect(result.current.feed.map((entry) => entry.text)).toEqual(['Recording resumed', 'Recording paused']);
    expect(result.current.waiting).toBe(0);
    expect(readCalls).toBe(1);
  });

  it('a resync during a pause reads only after resume', async () => {
    reads = [listOf([session()]), listOf([session({ status: 'STOPPED', version: 9 })], 30)];
    const { result } = await connected();
    act(() => result.current.pause());
    send({ type: 'resync', seq: 25, at: T0 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(readCalls).toBe(1);
    expect(result.current.rows[0]?.status).toBe('RECORDING');

    act(() => result.current.resume());
    await waitFor(() => expect(result.current.rows[0]?.status).toBe('STOPPED'));
  });

  it('keeps following during a pause: a reconnect asks for what it has not received', async () => {
    const { result } = await connected();
    act(() => result.current.pause());
    send(frame({ seq: 11 }));
    const first = FakeEventSource.last();
    act(() => first.fail());
    await waitFor(() => expect(FakeEventSource.last()).not.toBe(first), { timeout: 3000 });
    expect(FakeEventSource.last().query('since')).toBe('11');
  });

  it('starts over when the working tenant changes: its own list, ticket and seq', async () => {
    reads = [listOf([session()], 900), listOf([session({ id: 'c-other' })], 4)];
    const { result, rerender } = await connected();
    const first = FakeEventSource.last();
    send(frame({ seq: 901 }));

    rerender({ tenantId: 't-2' });
    await waitFor(() => expect(result.current.rows.map((row) => row.id)).toEqual(['c-other']));
    await waitFor(() => expect(FakeEventSource.last()).not.toBe(first));
    expect(first.closed).toBe(true);
    expect(ticketScopes.at(-1)).toBe('consultation_live:t-2');
    expect(FakeEventSource.last().query('since')).toBe('4');
    expect(result.current.feed).toHaveLength(0);
  });

  it('closes the stream on unmount', async () => {
    const { unmount } = await connected();
    const source = FakeEventSource.last();
    unmount();
    expect(source.closed).toBe(true);
  });

  it('opens nothing with no working tenant, or when disabled', async () => {
    setup({ tenantId: null });
    setup({ tenantId: 't-1', enabled: false });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(readCalls).toBe(0);
    expect(ticketScopes).toHaveLength(0);
  });

  it('reports a 403 as forbidden and a missing tenant as no-tenant, and opens no stream', async () => {
    listResponse = () => Response.json({ statusCode: 403, code: 'CONSULTATION_LIVE_FORBIDDEN', message: 'no' }, { status: 403 });
    const forbidden = setup();
    await waitFor(() => expect(forbidden.result.current.refusal).toBe('forbidden'));
    expect(forbidden.result.current.error).toBeNull();

    listResponse = () => Response.json({ statusCode: 400, code: 'CONSULTATION_LIVE_TENANT_REQUIRED', message: 'pick' }, { status: 400 });
    const noTenant = setup({ tenantId: 't-2' });
    await waitFor(() => expect(noTenant.result.current.refusal).toBe('no-tenant'));
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('shows the first read failing as an error that try-again repeats', async () => {
    listResponse = () => Response.json({ message: 'boom' }, { status: 400 });
    const { result } = setup();
    await waitFor(() => expect(result.current.error).toBeTruthy());
    listResponse = null;
    act(() => result.current.tryAgain());
    await waitFor(() => expect(result.current.joined).toBe(true));
    expect(result.current.error).toBeNull();
  });

  it('a lost stream comes back when the network does, from the last seq, with no list read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result } = await connected();
      send(frame({ seq: 11 }));
      for (let drop = 0; drop < 6; drop += 1) {
        act(() => FakeEventSource.last().fail());
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6_000);
        });
      }
      expect(result.current.connection.status).toBe('lost');
      const opened = FakeEventSource.instances.length;
      const tickets = ticketScopes.length;
      const reads = readCalls;

      await act(async () => {
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(FakeEventSource.instances).toHaveLength(opened + 1);
      expect(ticketScopes).toHaveLength(tickets + 1);
      expect(FakeEventSource.last().query('since')).toBe('11');
      act(() => FakeEventSource.last().open());
      expect(result.current.connection).toMatchObject({ status: 'open', staleSince: null });
      expect(readCalls).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });

  it('following one consultation: other sessions change nothing and need no read', async () => {
    reads = [listOf([session()])];
    const { result } = await connected({ tenantId: 't-1', focusId: 'c-1' });
    send(frame({ consultationId: 'c-other', type: 'opened', status: 'OPEN' }));
    expect(result.current.seq).toBe(11);
    send(frame({ seq: 12 }));
    expect(result.current.rows[0]?.status).toBe('PAUSED');
    expect(result.current.changes).toBe(1);
    expect(readCalls).toBe(1);
  });
});
