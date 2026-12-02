/**
 * TASK-1184 W2b (§5.3 gap) — the bridge's durability wait behind `audio_ack`.
 *
 * One `WAITAOF` per ack interval for the whole pod. It runs on a SIBLING connection after a probe
 * write, never on the audio writer: `WAITAOF` blocks its connection, and every XADD queued behind
 * it would stall. Coverage holds because the probe's replication offset sits above every XADD
 * resolved before it — provided both connections reach the same server and the writer did not
 * reconnect in between, which the bridge checks and reports as unmet otherwise.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { standaloneRedisSpec, type RedisConnectionSpec } from '../../../baseServices/redis/connection/redis-connection-spec';
import { keyHashSlot } from '../../../baseServices/redis/connection/redis-slot';
import { STT_AUDIO_DURABILITY_WAITAOF } from '../../../settings-registry/descriptors/stt-gateway.descriptors';
import { register } from 'prom-client';
import { STT_GATEWAY_AUDIO_DURABILITY_REPLICAS_REQUIRED } from '../stt-gateway.metrics';

type Handler = (...args: unknown[]) => void;

interface FakeConn {
  name: string | undefined;
  options: { host?: string; port?: number };
  stream: { remoteAddress?: string; remotePort?: number };
  handlers: Record<string, Handler[]>;
  commands: string[];
  waitReply: unknown;
  /** TASK-1184 OD-W7-62 — this node's `INFO replication` answer (an Error is an error reply). */
  infoReply: unknown;
  xadd: ReturnType<typeof vi.fn>;
  exists: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  call: ReturnType<typeof vi.fn>;
  on: (event: string, h: Handler) => FakeConn;
  emit: (event: string, ...args: unknown[]) => void;
  quit: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

const conns: FakeConn[] = [];

/** A primary's `INFO replication` body with one `slaveN:` line per replica, in the given states. */
function infoReplication(...states: string[]): string {
  return [
    '# Replication',
    'role:master',
    `connected_slaves:${states.length}`,
    ...states.map((state, i) => `slave${i}:ip=10.0.9.${i},port=6379,state=${state},offset=4242,lag=0`),
    'master_failover_state:no-failover',
    'master_repl_offset:4242',
    '',
  ].join('\r\n');
}

function makeConn(name: string | undefined, host = '10.0.0.1', port = 6379): FakeConn {
  const conn: FakeConn = {
    name,
    options: { host, port },
    stream: { remoteAddress: host, remotePort: port },
    handlers: {},
    commands: [],
    waitReply: [1, 1],
    infoReply: infoReplication('online'),
    xadd: vi.fn(async (key: string) => {
      conn.commands.push(`XADD ${key}`);
      return '1-0';
    }),
    exists: vi.fn().mockResolvedValue(0),
    set: vi.fn(async (key: string) => {
      conn.commands.push(`SET ${key}`);
      return 'OK';
    }),
    call: vi.fn(async (...args: unknown[]) => {
      conn.commands.push(args.join(' '));
      const reply = args[0] === 'INFO' ? conn.infoReply : conn.waitReply;
      if (reply instanceof Error) throw reply;
      return reply;
    }),
    on(event, h) {
      (conn.handlers[event] ??= []).push(h);
      return conn;
    },
    emit(event, ...args) {
      for (const h of conn.handlers[event] ?? []) h(...args);
    },
    quit: vi.fn().mockResolvedValue('OK'),
    disconnect: vi.fn(),
  };
  return conn;
}

/** A fake ioredis `Cluster`: per-master node connections, a slot map, `+node` events. */
interface FakeCluster extends FakeConn {
  masters: FakeConn[];
  slots: string[][];
  nodes: (role: string) => FakeConn[];
  sendCommand: (...args: unknown[]) => unknown;
  refreshSlotsCache: ReturnType<typeof vi.fn>;
}
let clusterLayout: Array<{ host: string; port: number; slotKeys: string[] }> = [];

function MockRedis(this: unknown, opts: { connectionName?: string } = {}) {
  const conn = makeConn(opts.connectionName);
  conns.push(conn);
  return conn;
}
function MockCluster(this: unknown, _seeds: unknown, opts: { redisOptions?: { connectionName?: string } } = {}) {
  const base = makeConn(opts.redisOptions?.connectionName) as FakeCluster;
  // Like ioredis: the node list and slot map are a snapshot, re-read only by `refreshSlotsCache`.
  const load = () => {
    base.masters = clusterLayout.map(({ host, port }) => makeConn(`${opts.redisOptions?.connectionName}@${port}`, host, port));
    base.slots = [];
    clusterLayout.forEach(({ host, port, slotKeys }) => {
      for (const key of slotKeys) base.slots[keyHashSlot(key)] = [`${host}:${port}`];
    });
  };
  load();
  base.nodes = () => base.masters;
  base.sendCommand = vi.fn();
  base.refreshSlotsCache = vi.fn((callback?: (err?: Error) => void) => {
    load();
    callback?.();
  });
  conns.push(base);
  return base;
}
(MockRedis as unknown as { Cluster: unknown }).Cluster = MockCluster;

vi.mock('ioredis', () => ({ default: MockRedis }));

/* eslint-disable @typescript-eslint/no-explicit-any */
const configService = (spec: RedisConnectionSpec = standaloneRedisSpec({ host: '10.0.0.1', port: 6379 })) =>
  ({ isRedisConfigured: vi.fn().mockReturnValue(true), getRedisConnectionSpec: vi.fn().mockReturnValue(spec) }) as any;

const conn = (name: string) => conns.find((c) => c.name === name)!;
// TASK-1184 OD-W7-62 — level `replica` waits for every replica online on the primary (min 1).
const REPLICA = STT_AUDIO_DURABILITY_WAITAOF.replica!;

describe('TASK-1184 W2b — StreamingAudioBridgeService.waitForAudioDurability', () => {
  let service: StreamingAudioBridgeService;

  beforeEach(async () => {
    conns.length = 0;
    clusterLayout = [];
    service = new StreamingAudioBridgeService(configService());
    await service.connect();
  });

  afterEach(async () => {
    await service.disconnect();
  });

  it('probes and waits on a sibling durability connection — never on the audio writer', async () => {
    await service.writeAudioFrame('s1', 1, Buffer.alloc(4));
    const outcome = await service.waitForAudioDurability(REPLICA, 2000);

    expect(outcome).toEqual({ met: true });
    const durability = conn('hope-audio-durability');
    expect(durability.commands).toEqual(['INFO replication', expect.stringMatching(/^SET hope:aof-probe:\{.+\}$/), 'WAITAOF 1 1 2000']);
    expect(conn('hope-audio-writer').commands.every((c) => c.startsWith('XADD'))).toBe(true);
  });

  it('a short reply (fewer replicas than asked, or a timeout) is unmet', async () => {
    await service.writeAudioFrame('s1', 1, Buffer.alloc(4));
    await service.waitForAudioDurability(REPLICA, 2000); // creates the durability connection
    conn('hope-audio-durability').waitReply = [1, 0];
    expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'short' });
  });

  it('an error reply (AOF disabled, connection error) is unmet, never durable', async () => {
    await service.waitForAudioDurability(REPLICA, 2000);
    conn('hope-audio-durability').waitReply = new Error('ERR WAITAOF cannot be used when numlocal is set but appendonly is disabled.');
    expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'error' });
  });

  it('a writer reconnect since the last wait is reported once as `reconnected`, without waiting', async () => {
    await service.waitForAudioDurability(REPLICA, 2000);
    const durability = conn('hope-audio-durability');
    durability.commands.length = 0;

    conn('hope-audio-writer').emit('close');
    expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'reconnected' });
    expect(durability.commands).toEqual([]);
    expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: true });
  });

  it('a writer reconnect DURING the wait is `reconnected`, even when the wait itself was met', async () => {
    await service.waitForAudioDurability(REPLICA, 2000);
    const durability = conn('hope-audio-durability');
    const original = durability.call.getMockImplementation()!;
    durability.call.mockImplementation(async (...args: unknown[]) => {
      if (args[0] !== 'WAITAOF') return original(...args);
      conn('hope-audio-writer').emit('close');
      return [1, 1];
    });
    expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'reconnected' });
  });

  it('the durability connection on a different server than the writer (mid-failover) is unmet', async () => {
    await service.waitForAudioDurability(REPLICA, 2000);
    conn('hope-audio-durability').stream = { remoteAddress: '10.0.0.2', remotePort: 6379 };
    expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'endpoint-mismatch' });
  });

  describe('TASK-1184 OD-W7-62 (F-E6-9) — `replica` waits for EVERY replica online on the primary', () => {
    const gauge = async () => (await register.getSingleMetric(STT_GATEWAY_AUDIO_DURABILITY_REPLICAS_REQUIRED)!.get()).values[0]?.value;

    it('the level table marks `replica` as all-online, not a fixed count', () => {
      expect(REPLICA).toEqual({ numLocal: 1, numReplicas: 'all-online' });
    });

    it('two online replicas: INFO replication first, then WAITAOF 1 2; a reply from one replica is `short`', async () => {
      await service.writeAudioFrame('s1', 1, Buffer.alloc(4));
      await service.waitForAudioDurability(REPLICA, 2000); // creates the durability connection
      const durability = conn('hope-audio-durability');
      durability.commands.length = 0;
      durability.infoReply = infoReplication('online', 'online');
      durability.waitReply = [1, 1];

      expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'short' });
      expect(durability.commands).toEqual(['INFO replication', expect.stringMatching(/^SET hope:aof-probe:\{.+\}$/), 'WAITAOF 1 2 2000']);
      expect(await gauge()).toBe(2);

      durability.waitReply = [1, 2];
      expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: true });
    });

    it.each([
      ['the other replica is still syncing (wait_bgsave)', infoReplication('online', 'wait_bgsave')],
      ['the other replica is absent', infoReplication('online')],
    ])('one online replica (%s): WAITAOF 1 1', async (_case, info) => {
      await service.waitForAudioDurability(REPLICA, 2000);
      const durability = conn('hope-audio-durability');
      durability.commands.length = 0;
      durability.infoReply = info;

      expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: true });
      expect(durability.commands.at(-1)).toBe('WAITAOF 1 1 2000');
      expect(await gauge()).toBe(1);
    });

    it('no online replica: still asks for 1, and the timed-out reply is `short`', async () => {
      await service.waitForAudioDurability(REPLICA, 2000);
      const durability = conn('hope-audio-durability');
      durability.commands.length = 0;
      durability.infoReply = infoReplication('wait_bgsave');
      durability.waitReply = [1, 0];

      expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'short' });
      expect(durability.commands.at(-1)).toBe('WAITAOF 1 1 2000');
    });

    it('an INFO error is unmet `error` — never a fallback to one replica', async () => {
      await service.waitForAudioDurability(REPLICA, 2000);
      const durability = conn('hope-audio-durability');
      durability.commands.length = 0;
      durability.infoReply = new Error('Connection is closed.');

      expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'error' });
      expect(durability.commands).not.toContain('WAITAOF 1 1 2000');
    });

    it('a malformed INFO reply is unmet `error`', async () => {
      await service.waitForAudioDurability(REPLICA, 2000);
      conn('hope-audio-durability').infoReply = ['not', 'a', 'string'];
      expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'error' });
    });

    it('`local` (a fixed count) reads no INFO', async () => {
      await service.waitForAudioDurability(STT_AUDIO_DURABILITY_WAITAOF.local!, 2000);
      expect(conn('hope-audio-durability').commands).toEqual([expect.stringMatching(/^SET hope:aof-probe:\{.+\}$/), 'WAITAOF 1 0 2000']);
    });
  });

  it('without a writer the wait is unmet', async () => {
    await service.disconnect();
    expect(await service.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'not-connected' });
  });

  describe('cluster mode: one wait per primary that took writes in the interval', () => {
    const KEY_A = 'stt:{sess-a}:audio';
    const KEY_B = 'stt:{sess-b}:audio';

    beforeEach(async () => {
      await service.disconnect();
      conns.length = 0;
      clusterLayout = [
        { host: '10.0.1.1', port: 7000, slotKeys: [KEY_A] },
        { host: '10.0.1.2', port: 7001, slotKeys: [KEY_B] },
        { host: '10.0.1.3', port: 7002, slotKeys: [] },
      ];
      const spec: RedisConnectionSpec = { ...standaloneRedisSpec({ host: '10.0.1.1', port: 7000 }), mode: 'cluster' };
      service = new StreamingAudioBridgeService(configService(spec));
      await service.connect();
    });

    it('probes each touched primary through its own node connection, with a same-slot probe key', async () => {
      await service.writeAudioFrame('sess-a', 1, Buffer.alloc(4));
      await service.writeAudioFrame('sess-b', 1, Buffer.alloc(4));

      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });

      const nodes = (conn('hope-audio-durability') as FakeCluster).masters;
      expect(nodes[0]!.commands).toEqual(['INFO replication', 'SET hope:aof-probe:{sess-a}', 'WAITAOF 1 1 500']);
      expect(nodes[1]!.commands).toEqual(['INFO replication', 'SET hope:aof-probe:{sess-b}', 'WAITAOF 1 1 500']);
      expect(nodes[2]!.commands).toEqual([]);
    });

    it('a primary not met keeps its keys for the next interval; a met one is not probed again', async () => {
      // Nothing written yet: trivially met, and the durability cluster now exists.
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      const masters = (conn('hope-audio-durability') as FakeCluster).masters;
      expect(masters.flatMap((m) => m.commands)).toEqual([]);

      await service.writeAudioFrame('sess-a', 1, Buffer.alloc(4));
      await service.writeAudioFrame('sess-b', 1, Buffer.alloc(4));
      masters[1]!.waitReply = [1, 0];
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: false, reason: 'short', metSessionIds: new Set(['sess-a']) });

      masters.forEach((m) => (m.commands.length = 0));
      masters[1]!.waitReply = [1, 1];
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      // F-E13-11: primary 0 confirmed sess-a in the partly met wait, so only primary 1 is probed again.
      expect(masters[0]!.commands).toEqual([]);
      expect(masters[1]!.commands).toEqual(['INFO replication', 'SET hope:aof-probe:{sess-b}', 'WAITAOF 1 1 500']);

      masters.forEach((m) => (m.commands.length = 0));
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      expect(masters.flatMap((m) => m.commands)).toEqual([]);
    });

    it('OD-W7-62 — each primary gets its own N, read on its own node connection', async () => {
      // The durability cluster exists before the write so its node connections can be set up.
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      const masters = (conn('hope-audio-durability') as FakeCluster).masters;
      masters[0]!.infoReply = infoReplication('online', 'online');
      masters[1]!.infoReply = infoReplication('online', 'wait_bgsave');
      masters[0]!.waitReply = [1, 2];
      masters[1]!.waitReply = [1, 1];

      await service.writeAudioFrame('sess-a', 1, Buffer.alloc(4));
      await service.writeAudioFrame('sess-b', 1, Buffer.alloc(4));
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      expect(masters[0]!.commands).toEqual(['INFO replication', 'SET hope:aof-probe:{sess-a}', 'WAITAOF 1 2 500']);
      expect(masters[1]!.commands).toEqual(['INFO replication', 'SET hope:aof-probe:{sess-b}', 'WAITAOF 1 1 500']);
      expect(masters[2]!.commands).toEqual([]);

      // Primary 0 confirming only one of its two online replicas is not met, whatever primary 1 says.
      masters.forEach((m) => (m.commands.length = 0));
      masters[0]!.waitReply = [1, 1];
      await service.writeAudioFrame('sess-a', 2, Buffer.alloc(4));
      await service.writeAudioFrame('sess-b', 2, Buffer.alloc(4));
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: false, reason: 'short', metSessionIds: new Set(['sess-b']) });
    });

    it('OD-W7-62 — an INFO error on one primary is unmet `error`', async () => {
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      const masters = (conn('hope-audio-durability') as FakeCluster).masters;
      masters[1]!.infoReply = new Error('MOVED');
      await service.writeAudioFrame('sess-a', 1, Buffer.alloc(4));
      await service.writeAudioFrame('sess-b', 1, Buffer.alloc(4));
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: false, reason: 'error', metSessionIds: new Set(['sess-a']) });
    });

    // Lab E-13 r6 F-E13-11 — one wait used to cover every shard: a shard whose only replica was on
    // the stopped VM failed every wait, and no session on ANY shard was acked again.
    it('F-E13-11 — a primary that fails names the sessions the met primaries confirmed, and only its keys are kept', async () => {
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      const masters = (conn('hope-audio-durability') as FakeCluster).masters;
      masters[1]!.waitReply = new Error('NOREPLICAS Not enough good replicas to write.');
      await service.writeAudioFrame('sess-a', 1, Buffer.alloc(4));
      await service.writeAudioFrame('sess-b', 1, Buffer.alloc(4));

      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({
        met: false,
        reason: 'error',
        metSessionIds: new Set(['sess-a']),
      });

      // Next interval: only the failed primary is probed again.
      masters.forEach((m) => (m.commands.length = 0));
      masters[1]!.waitReply = [1, 0];
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: false, reason: 'short', metSessionIds: new Set() });
      expect(masters[0]!.commands).toEqual([]);
      expect(masters[1]!.commands).toEqual(['INFO replication', 'SET hope:aof-probe:{sess-b}', 'WAITAOF 1 1 500']);

      masters.forEach((m) => (m.commands.length = 0));
      masters[1]!.waitReply = [1, 1];
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
    });

    it('a writer node connection that closes counts as a writer reconnect', async () => {
      await service.writeAudioFrame('sess-a', 1, Buffer.alloc(4));
      const writer = conn('hope-audio-writer') as FakeCluster;
      writer.emit('+node', writer.masters[0]);
      await service.waitForAudioDurability(REPLICA, 500);
      writer.masters[0]!.emit('close');
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: false, reason: 'reconnected' });
    });

    it('a slot the writer has no owner for is unmet (`topology`), and its key is kept', async () => {
      await service.writeAudioFrame('sess-zzz', 1, Buffer.alloc(4));
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: false, reason: 'topology' });
    });

    it('lab E-13 F-E13-5 — a primary that restarts on a new IP (no failover) recovers on the next interval', async () => {
      // The durability cluster exists and has seen the old layout.
      await service.writeAudioFrame('sess-a', 1, Buffer.alloc(4));
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      const durability = conn('hope-audio-durability') as FakeCluster;

      // primary-0 comes back as primary on a new pod IP. The writer learns it (its XADDs hit the
      // dead address and ioredis refreshes); the durability cluster sends nothing, so it does not.
      clusterLayout[0] = { ...clusterLayout[0]!, host: '10.0.1.9' };
      const writer = conn('hope-audio-writer') as FakeCluster;
      writer.refreshSlotsCache();
      await service.writeAudioFrame('sess-a', 2, Buffer.alloc(4));

      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: false, reason: 'topology' });
      expect(durability.refreshSlotsCache).toHaveBeenCalled();
      expect(await service.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      expect(durability.masters[0]!.commands).toEqual(['INFO replication', 'SET hope:aof-probe:{sess-a}', 'WAITAOF 1 1 500']);
    });
  });
});
