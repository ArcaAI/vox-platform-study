/**
 * TASK-1143 AC-5 — a ticketed stream that reconnects by itself: a new single-use ticket for every
 * connection, the position asked for at that moment, a retry budget, and nothing left open afterwards.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTicketedStream, type StreamConnection } from '../live-stream';
import { FakeEventSource } from './fake-event-source';

let tickets = 0;
let mintBodies: unknown[] = [];

function stubMint(response?: () => Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: unknown, init?: RequestInit) => {
      mintBodies.push(JSON.parse(String(init?.body)));
      if (response) return response();
      tickets += 1;
      return Response.json({ ticket: `tkt-${tickets}`, expiresAt: 1, scope: 'x' });
    }),
  );
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  tickets = 0;
  mintBodies = [];
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  // This project runs in node; the stream listens on `window` for the network coming back.
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { origin: 'http://localhost:8868' } }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(query: () => Record<string, number | undefined> = () => ({})) {
  const connections: StreamConnection[] = [];
  const messages: string[] = [];
  const stream = openTicketedStream({
    path: 'admin/consultations/live/events',
    scope: 'consultation_live:t-1',
    query,
    onMessage: (data) => messages.push(data),
    onConnection: (connection) => connections.push(connection),
  });
  return { stream, connections, messages };
}

describe('openTicketedStream', () => {
  it('mints a ticket for the scope and connects to the gateway with it and the query, never a token', async () => {
    stubMint();
    open(() => ({ since: 42, empty: undefined }));
    await flush();

    expect(mintBodies).toEqual([{ scope: 'consultation_live:t-1' }]);
    const source = FakeEventSource.last();
    expect(new URL(source.url).pathname).toBe('/api/v1/admin/consultations/live/events');
    expect(source.query('ticket')).toBe('tkt-1');
    expect(source.query('since')).toBe('42');
    expect(source.url).not.toContain('empty');
    expect(source.url.toLowerCase()).not.toContain('bearer');
  });

  it('forwards frames and reports the connection', async () => {
    stubMint();
    const { connections, messages } = open();
    await flush();
    FakeEventSource.last().open();
    FakeEventSource.last().send({ a: 1 });
    expect(messages).toEqual(['{"a":1}']);
    expect(connections).toEqual([
      { status: 'connecting', attempt: 0 },
      { status: 'open', attempt: 0 },
    ]);
  });

  it('reconnects with a NEW ticket and the position it holds by then, and closes the dead source', async () => {
    stubMint();
    let since = 10;
    const { connections } = open(() => ({ since }));
    await flush();
    const first = FakeEventSource.last();
    first.open();
    since = 17;
    first.fail();
    expect(first.closed).toBe(true);
    expect(connections.at(-1)).toEqual({ status: 'reconnecting', attempt: 1 });

    await vi.advanceTimersByTimeAsync(1000);
    const second = FakeEventSource.last();
    expect(second).not.toBe(first);
    expect(second.query('ticket')).toBe('tkt-2');
    expect(second.query('since')).toBe('17');
  });

  it('gives up after its budget and says so', async () => {
    stubMint();
    const { connections } = open();
    await flush();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      FakeEventSource.last().fail();
      await vi.advanceTimersByTimeAsync(6000);
    }
    expect(FakeEventSource.instances).toHaveLength(6);
    FakeEventSource.last().fail();
    expect(connections.at(-1)).toEqual({ status: 'lost', attempt: 5 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeEventSource.instances).toHaveLength(6);
  });

  describe('the network coming back', () => {
    const networkReturns = async () => {
      window.dispatchEvent(new Event('online'));
      await flush();
    };

    async function lost(query: () => Record<string, number | undefined> = () => ({})) {
      const opened = open(query);
      await flush();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        FakeEventSource.last().fail();
        await vi.advanceTimersByTimeAsync(6000);
      }
      FakeEventSource.last().fail();
      expect(opened.connections.at(-1)?.status).toBe('lost');
      return opened;
    }

    it('reconnects a lost stream once, with a new ticket and the position it holds by then', async () => {
      let since = 10;
      stubMint();
      const { connections } = await lost(() => ({ since }));
      const before = FakeEventSource.instances.length;
      since = 23;

      await networkReturns();

      expect(connections.at(-1)).toEqual({ status: 'reconnecting', attempt: 1 });
      expect(FakeEventSource.instances).toHaveLength(before + 1);
      expect(FakeEventSource.last().query('ticket')).toBe(`tkt-${before + 1}`);
      expect(FakeEventSource.last().query('since')).toBe('23');

      FakeEventSource.last().open();
      expect(connections.at(-1)?.status).toBe('open');
    });

    it('one try: when it fails the stream is lost again, and no timer tries behind the reader', async () => {
      stubMint();
      const { connections } = await lost();
      await networkReturns();
      const after = FakeEventSource.instances.length;

      FakeEventSource.last().fail();
      expect(connections.at(-1)?.status).toBe('lost');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeEventSource.instances).toHaveLength(after);

      await networkReturns();
      expect(FakeEventSource.instances).toHaveLength(after + 1);
    });

    it('does nothing while the stream is not lost', async () => {
      stubMint();
      open();
      await flush();
      FakeEventSource.last().open();
      await networkReturns();
      expect(FakeEventSource.instances).toHaveLength(1);

      FakeEventSource.last().fail();
      await networkReturns();
      expect(FakeEventSource.instances).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(FakeEventSource.instances).toHaveLength(2);
    });

    it('a refused ticket stays refused: the network was not the problem', async () => {
      stubMint(() => Response.json({ message: 'no' }, { status: 403 }));
      open();
      await flush();
      await networkReturns();
      expect(mintBodies).toHaveLength(1);
    });

    it('a closed stream does not come back', async () => {
      stubMint();
      const { stream } = await lost();
      const before = FakeEventSource.instances.length;
      stream.close();
      await networkReturns();
      expect(FakeEventSource.instances).toHaveLength(before);
    });
  });

  it('an open that ends at once uses up the budget, even when it delivered a frame first', async () => {
    stubMint();
    const { connections } = open();
    await flush();
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const source = FakeEventSource.last();
      source.open();
      source.send({ type: 'resync', seq: 0 });
      source.fail();
      await vi.advanceTimersByTimeAsync(6000);
    }
    expect(connections.at(-1)?.status).toBe('lost');
  });

  it('a connection that held for a while earns its budget back', async () => {
    stubMint();
    const { connections } = open();
    await flush();
    FakeEventSource.last().fail();
    await vi.advanceTimersByTimeAsync(1000);
    FakeEventSource.last().open();
    await vi.advanceTimersByTimeAsync(20_000);
    FakeEventSource.last().fail();
    expect(connections.at(-1)).toEqual({ status: 'reconnecting', attempt: 1 });
  });

  it('a refused ticket does not retry', async () => {
    stubMint(() => Response.json({ message: 'no' }, { status: 403 }));
    const { connections } = open();
    await flush();
    expect(connections.at(-1)).toEqual({ status: 'lost', attempt: 0 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mintBodies).toHaveLength(1);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('a ticket request that failed in transit retries', async () => {
    stubMint(() => Response.json({ message: 'down' }, { status: 503 }));
    const { connections } = open();
    await flush();
    expect(connections.at(-1)).toEqual({ status: 'reconnecting', attempt: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mintBodies).toHaveLength(2);
  });

  it('close ends everything: the source, a pending retry and a ticket still in flight', async () => {
    stubMint();
    const { stream } = open();
    await flush();
    const source = FakeEventSource.last();
    source.fail();
    stream.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeEventSource.instances).toHaveLength(1);

    const inFlight = open();
    inFlight.stream.close();
    await flush();
    expect(FakeEventSource.instances).toHaveLength(1);

    const openOne = open();
    await flush();
    const live = FakeEventSource.last();
    openOne.stream.close();
    expect(live.closed).toBe(true);
  });
});
