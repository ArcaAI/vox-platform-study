/**
 * TASK-1184 W5b (OD-6) — the run-stream hub on a Redis Cluster.
 *
 * - The hub multiplexes every watched run into ONE `XREAD … STREAMS k1 k2 …`. A Cluster refuses a
 *   multi-key command over two slots (CROSSSLOT), so in cluster mode the read is split: one
 *   non-blocking `XREAD` per slot group, then a short poll when nothing arrived.
 * - A run started before W5b keeps its legacy `wf:run:<runId>:…` keys (W5B-LEGACY-KEYS): the hub's
 *   appends, its terminal backstop and its `lastSeq` follow the run's own layout.
 * - The orphan sweep walks the `:events` keys of BOTH layouts.
 */
import { describe, expect, it } from 'vitest';
import { LEGACY_RUN_STREAM_KEYS, RUN_EVENTS_KEY, RUN_SEQ_KEY } from '@arcaai/async-contract';
import { keyHashSlot } from '@arcaai/applications';
import { RunEventStreamHub } from '../run-event-stream-hub';
import { FakeRedisServer } from './fake-redis-streams';

const TS = '2026-11-20T10:00:00.000Z';

function build(server: FakeRedisServer, mode: 'standalone' | 'cluster') {
  const config = {
    isRedisConfigured: () => true,
    getRedisConnectionSpec: () => ({ mode, endpoints: [{ host: 'h', port: 1 }], tls: false }),
  };
  const hub = new RunEventStreamHub(config as never, undefined);
  const made: ReturnType<FakeRedisServer['connection']>[] = [];
  hub.connectionFactory = () => {
    const connection = server.connection();
    // A Cluster node refuses a multi-key command over two slots.
    const xread = connection.xread.bind(connection);
    connection.xread = (...args: (string | number)[]) => {
      const streams = args.map(String);
      const at = streams.findIndex((a) => a.toUpperCase() === 'STREAMS');
      const rest = streams.slice(at + 1);
      const keys = rest.slice(0, rest.length / 2);
      if (mode === 'cluster' && new Set(keys.map((k) => keyHashSlot(k))).size > 1) {
        return Promise.reject(new Error("CROSSSLOT Keys in request don't hash to the same slot"));
      }
      return xread(...args);
    };
    made.push(connection);
    return connection as never;
  };
  return { hub, made };
}

/** Two run ids whose tagged keys land in different slots. */
function twoSlots(): [string, string] {
  const a = 'run-a';
  for (let i = 0; i < 1000; i++) {
    const b = `run-b${i}`;
    if (keyHashSlot(RUN_EVENTS_KEY(a)) !== keyHashSlot(RUN_EVENTS_KEY(b))) return [a, b];
  }
  throw new Error('no second slot found');
}

describe('RunEventStreamHub on a Redis Cluster (TASK-1184 W5b)', () => {
  it('cluster mode: reads of runs in different slots both resolve, and no XREAD spans two slots', async () => {
    const server = new FakeRedisServer();
    const { hub } = build(server, 'cluster');
    const [a, b] = twoSlots();

    const readA = hub.read(RUN_EVENTS_KEY(a), '0-0', { timeoutMs: 2_000 });
    const readB = hub.read(RUN_EVENTS_KEY(b), '0-0', { timeoutMs: 2_000 });
    await hub.append({ runId: a, type: 'transcript.final', ts: TS, data: { text: 'one' } });
    await hub.append({ runId: b, type: 'transcript.final', ts: TS, data: { text: 'two' } });

    expect((await readA).length).toBe(1);
    expect((await readB).length).toBe(1);
    await hub.onModuleDestroy();
  });

  it('standalone mode keeps the one multiplexed XREAD', async () => {
    const server = new FakeRedisServer();
    const { hub, made } = build(server, 'standalone');
    const [a, b] = twoSlots();

    const reads = [hub.read(RUN_EVENTS_KEY(a), '0-0', { timeoutMs: 2_000 }), hub.read(RUN_EVENTS_KEY(b), '0-0', { timeoutMs: 2_000 })];
    await new Promise((r) => setTimeout(r, 20));
    await hub.append({ runId: a, type: 'transcript.final', ts: TS, data: { text: 'one' } });
    await hub.append({ runId: b, type: 'transcript.final', ts: TS, data: { text: 'two' } });
    await Promise.all(reads);

    expect(made.some((c) => c.commands.includes('xread'))).toBe(true);
    await hub.onModuleDestroy();
  });

  it('a run that already has legacy keys keeps appending there; a new run is tagged', async () => {
    const server = new FakeRedisServer();
    const { hub } = build(server, 'standalone');
    server.strings.set(LEGACY_RUN_STREAM_KEYS.seq('old'), '41');

    expect((await hub.append({ runId: 'old', type: 'transcript.final', ts: TS, data: { text: 'x' } }))?.seq).toBe(42);
    expect(server.streams.has(LEGACY_RUN_STREAM_KEYS.events('old'))).toBe(true);
    expect(await hub.lastSeq('old')).toBe(42);
    expect(await hub.eventsKeyFor('old')).toBe(LEGACY_RUN_STREAM_KEYS.events('old'));

    expect((await hub.append({ runId: 'new', type: 'transcript.final', ts: TS, data: { text: 'y' } }))?.seq).toBe(1);
    expect(server.strings.get(RUN_SEQ_KEY('new'))).toBe('1');
    expect(await hub.eventsKeyFor('new')).toBe(RUN_EVENTS_KEY('new'));
    await hub.onModuleDestroy();
  });

  it('the terminal backstop expires the keys of the run`s own layout', async () => {
    const server = new FakeRedisServer();
    const { hub } = build(server, 'standalone');
    server.strings.set(LEGACY_RUN_STREAM_KEYS.seq('old'), '3');
    await hub.expireAfterTerminal('old');
    expect(server.ttls.has(LEGACY_RUN_STREAM_KEYS.seq('old'))).toBe(true);
    expect(server.ttls.has(RUN_SEQ_KEY('old'))).toBe(false);
    await hub.onModuleDestroy();
  });

  it('the orphan scan pattern matches the events keys of both layouts', () => {
    expect(RunEventStreamHub.EVENTS_KEY_PATTERN).toBe('wf:run:*:events');
  });

  it('cluster mode: the orphan scan walks every master in one call (a SCAN cursor covers one node)', async () => {
    const server = new FakeRedisServer();
    const { hub } = build(server, 'cluster');
    const node = (keys: string[]) => ({ scan: async () => ['0', keys] as [string, string[]] });
    hub.connectionFactory = () => ({ nodes: () => [node(['wf:run:{a}:events']), node(['wf:run:b:events'])] }) as never;

    const page = await hub.scanRunEventKeys('0', 100);

    expect(page.cursor).toBe('0');
    expect(page.keys.sort()).toEqual(['wf:run:b:events', 'wf:run:{a}:events']);
  });
});
