/**
 * TASK-1184 W2c (OD-9, E-2) — the audio writer topology, chosen by `sttStreaming.audioWriter.mode`.
 *
 * - `single` (default): exactly today's writer, ONE connection, autopipelining off;
 * - `autopipeline`: one connection with ioredis `enableAutoPipelining: true`;
 * - `pool`: `sttStreaming.audioWriter.poolSize` connections, each session pinned to one by a
 *   stable hash of its id, so a session's XADDs stay FIFO on one socket.
 *
 * The backlog bound stays gateway-wide (summed over the pool), and the W2b durability wait must
 * vouch for every writer connection, not only the first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamingAudioBridgeService } from '../streamingAudioBridge.service';
import { audioWriterIndexFor, resolveAudioWriterTopology } from '../stt-audio-writer-topology';
import { sttGatewayAudioWriterConnections, sttGatewayAudioXaddSeconds } from '../stt-gateway.metrics';
import { standaloneRedisSpec, type RedisConnectionSpec } from '../../../baseServices/redis/connection/redis-connection-spec';
import { keyHashSlot } from '../../../baseServices/redis/connection/redis-slot';
import { DEFAULT_AUDIO_WRITER_MAX_QUEUED } from '../../../baseServices/redis/connection/redis-client.factory';
import {
  STT_AUDIO_WRITER_MODE_KEY,
  STT_AUDIO_WRITER_POOL_SIZE_KEY,
} from '../../../settings-registry/descriptors/stt-gateway.descriptors';

type Handler = (...args: unknown[]) => void;

interface FakeConn {
  name: string | undefined;
  opts: Record<string, unknown>;
  options: { host?: string; port?: number };
  stream: { remoteAddress?: string; remotePort?: number };
  handlers: Record<string, Handler[]>;
  commands: string[];
  backlog: number;
  waitReply: unknown;
  xadd: ReturnType<typeof vi.fn>;
  exists: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  call: ReturnType<typeof vi.fn>;
  on: (event: string, h: Handler) => FakeConn;
  emit: (event: string, ...args: unknown[]) => void;
  quit: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  readonly commandQueue: { length: number };
  readonly offlineQueue: { length: number };
}

const conns: FakeConn[] = [];

function makeConn(name: string | undefined, opts: Record<string, unknown>, host = '10.0.0.1', port = 6379): FakeConn {
  const conn: FakeConn = {
    name,
    opts,
    options: { host, port },
    stream: { remoteAddress: host, remotePort: port },
    handlers: {},
    commands: [],
    backlog: 0,
    waitReply: [1, 1],
    xadd: vi.fn(async (key: string, ...rest: unknown[]) => {
      const seqAt = rest.indexOf('seq');
      conn.commands.push(seqAt >= 0 ? `XADD ${key} seq=${String(rest[seqAt + 1])}` : `XADD ${key} ${rest.join(' ')}`);
      return '1-0';
    }),
    exists: vi.fn().mockResolvedValue(0),
    set: vi.fn(async (key: string) => {
      conn.commands.push(`SET ${key}`);
      return 'OK';
    }),
    call: vi.fn(async (...args: unknown[]) => {
      conn.commands.push(args.join(' '));
      return conn.waitReply;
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
    get commandQueue() {
      return { length: conn.backlog };
    },
    get offlineQueue() {
      return { length: 0 };
    },
  };
  return conn;
}

interface FakeCluster extends FakeConn {
  masters: FakeConn[];
  slots: string[][];
  nodes: (role: string) => FakeConn[];
}
let clusterLayout: Array<{ host: string; port: number; slotKeys: string[] }> = [];

function MockRedis(this: unknown, opts: Record<string, unknown> = {}) {
  const conn = makeConn(opts.connectionName as string | undefined, opts);
  conns.push(conn);
  return conn;
}
function MockCluster(this: unknown, _seeds: unknown, opts: Record<string, unknown> & { redisOptions?: { connectionName?: string } } = {}) {
  const name = opts.redisOptions?.connectionName;
  const base = makeConn(name, opts) as FakeCluster;
  base.masters = clusterLayout.map(({ host, port }) => makeConn(`${name}@${port}`, {}, host, port));
  base.slots = [];
  clusterLayout.forEach(({ host, port, slotKeys }) => {
    for (const key of slotKeys) base.slots[keyHashSlot(key)] = [`${host}:${port}`];
  });
  base.nodes = () => base.masters;
  // The factory's same-slot guard (W5b) wraps `sendCommand`.
  (base as unknown as { sendCommand: unknown }).sendCommand = vi.fn();
  conns.push(base);
  return base;
}
(MockRedis as unknown as { Cluster: unknown }).Cluster = MockCluster;

vi.mock('ioredis', () => ({ default: MockRedis }));

/* eslint-disable @typescript-eslint/no-explicit-any */
const configService = (spec: RedisConnectionSpec = standaloneRedisSpec({ host: '10.0.0.1', port: 6379 })) =>
  ({ isRedisConfigured: vi.fn().mockReturnValue(true), getRedisConnectionSpec: vi.fn().mockReturnValue(spec) }) as any;

/** A SYSTEM-tier settings cache holding exactly `rows`. */
const appSettings = (rows: Record<string, unknown>) =>
  ({
    hasSetting: vi.fn((key: string) => key in rows),
    getValueWithDefault: vi.fn((key: string, fallback: unknown) => (key in rows ? rows[key] : fallback)),
  }) as any;

const writers = () => conns.filter((c) => c.name?.startsWith('hope-audio-writer') && !c.name.includes('@'));
const conn = (name: string) => conns.find((c) => c.name === name)!;
const REPLICA = { numLocal: 1, numReplicas: 1 };

/** Session ids that the hash pins to two DIFFERENT writers of a pool of `size`. */
function sessionsOnDistinctWriters(size: number): [string, string] {
  const first = 'sess-0';
  for (let i = 1; i < 1000; i++) {
    const other = `sess-${i}`;
    if (audioWriterIndexFor(other, size) !== audioWriterIndexFor(first, size)) return [first, other];
  }
  throw new Error('hash never split two sessions');
}

describe('TASK-1184 W2c — resolveAudioWriterTopology', () => {
  it('no settings service, or no row: single, one connection', () => {
    expect(resolveAudioWriterTopology(undefined)).toEqual({ mode: 'single', connections: 1 });
    expect(resolveAudioWriterTopology(appSettings({}))).toEqual({ mode: 'single', connections: 1 });
  });

  it('autopipeline is one connection', () => {
    expect(resolveAudioWriterTopology(appSettings({ [STT_AUDIO_WRITER_MODE_KEY]: 'autopipeline' }))).toEqual({ mode: 'autopipeline', connections: 1 });
  });

  it('pool takes the governed size, default 2', () => {
    expect(resolveAudioWriterTopology(appSettings({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool' }))).toEqual({ mode: 'pool', connections: 2 });
    expect(
      resolveAudioWriterTopology(appSettings({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 5 })),
    ).toEqual({ mode: 'pool', connections: 5 });
  });

  it.each(['turbo', '', 3, null, { mode: 'pool' }])('an invalid mode (%j) falls back to single', (value) => {
    expect(resolveAudioWriterTopology(appSettings({ [STT_AUDIO_WRITER_MODE_KEY]: value }))).toEqual({ mode: 'single', connections: 1 });
  });

  it.each([1, 17, 2.5, '4', null])('an invalid pool size (%j) falls back to the default 2', (value) => {
    expect(
      resolveAudioWriterTopology(appSettings({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: value })),
    ).toEqual({ mode: 'pool', connections: 2 });
  });
});

describe('TASK-1184 W2c — audioWriterIndexFor', () => {
  it('is stable for a session and inside the pool', () => {
    for (let i = 0; i < 200; i++) {
      const id = `0193f0a2-7c1d-7e4f-9a${String(i).padStart(2, '0')}-1b2c3d4e5f60`;
      const index = audioWriterIndexFor(id, 7);
      expect(index).toBe(audioWriterIndexFor(id, 7));
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(7);
    }
  });

  it('spreads sessions over every writer', () => {
    const used = new Set(Array.from({ length: 400 }, (_, i) => audioWriterIndexFor(`session-${i}`, 4)));
    expect([...used].sort()).toEqual([0, 1, 2, 3]);
  });

  it('a pool of one is always writer 0', () => {
    expect(audioWriterIndexFor('anything', 1)).toBe(0);
  });
});

describe('TASK-1184 W2c — StreamingAudioBridgeService writer modes', () => {
  let service: StreamingAudioBridgeService | undefined;

  const start = async (rows: Record<string, unknown> | undefined, spec?: RedisConnectionSpec) => {
    service = new StreamingAudioBridgeService(configService(spec), rows === undefined ? undefined : appSettings(rows));
    await service.connect();
    return service;
  };

  beforeEach(() => {
    conns.length = 0;
    clusterLayout = [];
  });

  afterEach(async () => {
    await service?.disconnect();
    service = undefined;
  });

  it('single (no settings service at all): ONE writer named hope-audio-writer, autopipelining off', async () => {
    await start(undefined);
    expect(writers().map((w) => w.name)).toEqual(['hope-audio-writer']);
    expect(writers()[0]!.opts.enableAutoPipelining).toBe(false);
  });

  it('single (explicit row) is the same one connection', async () => {
    await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'single', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 8 });
    expect(writers().map((w) => w.name)).toEqual(['hope-audio-writer']);
    expect(writers()[0]!.opts.enableAutoPipelining).toBe(false);
  });

  it('an invalid mode row falls back to the single writer', async () => {
    await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'turbo' });
    expect(writers().map((w) => w.name)).toEqual(['hope-audio-writer']);
    expect(writers()[0]!.opts.enableAutoPipelining).toBe(false);
  });

  it('autopipeline: one writer with enableAutoPipelining true', async () => {
    await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'autopipeline' });
    expect(writers().map((w) => w.name)).toEqual(['hope-audio-writer']);
    expect(writers()[0]!.opts.enableAutoPipelining).toBe(true);
  });

  it('autopipeline in cluster mode reaches the Cluster options', async () => {
    clusterLayout = [{ host: '10.0.1.1', port: 7000, slotKeys: [] }];
    await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'autopipeline' }, { ...standaloneRedisSpec({ host: '10.0.1.1', port: 7000 }), mode: 'cluster' });
    expect(writers()).toHaveLength(1);
    expect(writers()[0]!.opts.enableAutoPipelining).toBe(true);
  });

  it('pool: poolSize writers, numbered for CLIENT LIST, autopipelining off on each', async () => {
    await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 3 });
    expect(writers().map((w) => w.name)).toEqual(['hope-audio-writer-0', 'hope-audio-writer-1', 'hope-audio-writer-2']);
    expect(writers().every((w) => w.opts.enableAutoPipelining === false)).toBe(true);
  });

  it('pool: every frame of a session goes to its pinned writer, in seq order, under concurrent sessions', async () => {
    const bridge = await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 4 });
    const sessions = Array.from({ length: 12 }, (_, i) => `sess-${i}`);
    const writes: Promise<void>[] = [];
    for (let seq = 1; seq <= 20; seq++) {
      for (const sid of sessions) writes.push(bridge.writeAudioFrame(sid, seq, Buffer.alloc(2)));
    }
    await Promise.all(writes);

    const pool = writers();
    for (const sid of sessions) {
      const key = `stt:{${sid}}:audio `;
      const holders = pool.filter((w) => w.commands.some((c) => c.startsWith(`XADD ${key}`)));
      expect(holders).toEqual([pool[audioWriterIndexFor(sid, 4)]]);
      const seqs = holders[0]!.commands.filter((c) => c.startsWith(`XADD ${key}`)).map((c) => Number(c.split('seq=')[1]));
      expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    }
    expect(pool.filter((w) => w.commands.length > 0).length).toBeGreaterThan(1);
  });

  it('pool: a control command rides the session’s own writer (same order as its audio)', async () => {
    const bridge = await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 4 });
    const [a, b] = sessionsOnDistinctWriters(4);
    await bridge.writeAudioFrame(a, 1, Buffer.alloc(2));
    await bridge.writeControlCommand(a, 'finalize');
    await bridge.writeControlCommand(b, 'finalize');
    const wa = writers()[audioWriterIndexFor(a, 4)]!;
    const wb = writers()[audioWriterIndexFor(b, 4)]!;
    expect(wa.commands).toEqual([`XADD stt:{${a}}:audio seq=1`, expect.stringMatching(new RegExp(`^XADD stt:\\{${a}\\}:control \\* action finalize`))]);
    expect(wb.commands).toEqual([expect.stringMatching(new RegExp(`^XADD stt:\\{${b}\\}:control \\* action finalize`))]);
  });

  describe('backlog: one gateway-wide bound across the pool', () => {
    it('single: the one writer reaching the bound saturates', async () => {
      const bridge = await start(undefined);
      writers()[0]!.backlog = DEFAULT_AUDIO_WRITER_MAX_QUEUED - 1;
      expect(bridge.isAudioBacklogSaturated()).toBe(false);
      writers()[0]!.backlog = DEFAULT_AUDIO_WRITER_MAX_QUEUED;
      expect(bridge.isAudioBacklogSaturated()).toBe(true);
    });

    it('pool: the SUM over writers is compared with the bound, so N connections never hold N× the memory', async () => {
      const bridge = await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 3 });
      const [w0, w1, w2] = writers();
      const third = Math.floor(DEFAULT_AUDIO_WRITER_MAX_QUEUED / 3);
      w0!.backlog = third;
      w1!.backlog = third;
      w2!.backlog = third;
      expect(bridge.isAudioBacklogSaturated()).toBe(third * 3 >= DEFAULT_AUDIO_WRITER_MAX_QUEUED);
      w2!.backlog = DEFAULT_AUDIO_WRITER_MAX_QUEUED - 2 * third;
      expect(bridge.isAudioBacklogSaturated()).toBe(true);
    });
  });

  describe('durability wait covers every writer of the pool', () => {
    const POOL = { [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 2 };

    it('standalone: writes on two writers are covered by ONE probe on the one primary', async () => {
      const bridge = await start(POOL);
      const [a, b] = sessionsOnDistinctWriters(2);
      await bridge.writeAudioFrame(a, 1, Buffer.alloc(2));
      await bridge.writeAudioFrame(b, 1, Buffer.alloc(2));
      expect(await bridge.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: true });
      expect(conn('hope-audio-durability').commands).toEqual([expect.stringMatching(/^SET hope:aof-probe:\{.+\}$/), 'WAITAOF 1 1 2000']);
    });

    it('a reconnect of ANY writer (not only writer 0) is `reconnected`', async () => {
      const bridge = await start(POOL);
      await bridge.waitForAudioDurability(REPLICA, 2000);
      conn('hope-audio-writer-1').emit('close');
      expect(await bridge.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'reconnected' });
    });

    it('a writer that reached a different server than the probe (mid-failover) is `endpoint-mismatch`', async () => {
      const bridge = await start(POOL);
      await bridge.waitForAudioDurability(REPLICA, 2000);
      conn('hope-audio-writer-1').stream = { remoteAddress: '10.0.0.2', remotePort: 6379 };
      expect(await bridge.waitForAudioDurability(REPLICA, 2000)).toEqual({ met: false, reason: 'endpoint-mismatch' });
    });

    it('cluster: each touched primary is probed, through the slot map of the writer that wrote the key', async () => {
      const [a, b] = sessionsOnDistinctWriters(2);
      const keyA = `stt:{${a}}:audio`;
      const keyB = `stt:{${b}}:audio`;
      clusterLayout = [
        { host: '10.0.1.1', port: 7000, slotKeys: [keyA] },
        { host: '10.0.1.2', port: 7001, slotKeys: [keyB] },
      ];
      const bridge = await start(POOL, { ...standaloneRedisSpec({ host: '10.0.1.1', port: 7000 }), mode: 'cluster' });
      // Writer 0's slot map knows only a's slot; writer 1's only b's: each key must be routed
      // through the map of the writer that actually wrote it.
      const pool = writers() as FakeCluster[];
      pool[audioWriterIndexFor(a, 2)]!.slots = [];
      pool[audioWriterIndexFor(a, 2)]!.slots[keyHashSlot(keyA)] = ['10.0.1.1:7000'];
      pool[audioWriterIndexFor(b, 2)]!.slots = [];
      pool[audioWriterIndexFor(b, 2)]!.slots[keyHashSlot(keyB)] = ['10.0.1.2:7001'];

      await bridge.writeAudioFrame(a, 1, Buffer.alloc(2));
      await bridge.writeAudioFrame(b, 1, Buffer.alloc(2));
      expect(await bridge.waitForAudioDurability(REPLICA, 500)).toEqual({ met: true });
      const masters = (conn('hope-audio-durability') as FakeCluster).masters;
      expect(masters[0]!.commands).toEqual([`SET hope:aof-probe:{${a}}`, 'WAITAOF 1 1 500']);
      expect(masters[1]!.commands).toEqual([`SET hope:aof-probe:{${b}}`, 'WAITAOF 1 1 500']);
    });

    it('cluster: a node close on any pool writer is `reconnected`', async () => {
      clusterLayout = [{ host: '10.0.1.1', port: 7000, slotKeys: [] }];
      const bridge = await start(POOL, { ...standaloneRedisSpec({ host: '10.0.1.1', port: 7000 }), mode: 'cluster' });
      const w1 = conn('hope-audio-writer-1') as FakeCluster;
      w1.emit('+node', w1.masters[0]);
      await bridge.waitForAudioDurability(REPLICA, 500);
      w1.masters[0]!.emit('close');
      expect(await bridge.waitForAudioDurability(REPLICA, 500)).toEqual({ met: false, reason: 'reconnected' });
    });
  });

  describe('metrics: E-2 reads per-variant numbers', () => {
    const xaddCountFor = async (writer: string): Promise<number> => {
      const data = await sttGatewayAudioXaddSeconds.get();
      return data.values
        .filter((v) => v.metricName?.endsWith('_count') && v.labels.writer === writer)
        .reduce((sum, v) => sum + v.value, 0);
    };

    it('the XADD ack histogram keeps its name and carries the writer index', async () => {
      const bridge = await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 2 });
      const [a, b] = sessionsOnDistinctWriters(2);
      const ia = String(audioWriterIndexFor(a, 2));
      const ib = String(audioWriterIndexFor(b, 2));
      const before = { a: await xaddCountFor(ia), b: await xaddCountFor(ib) };
      await bridge.writeAudioFrame(a, 1, Buffer.alloc(2));
      await bridge.writeAudioFrame(a, 2, Buffer.alloc(2));
      await bridge.writeAudioFrame(b, 1, Buffer.alloc(2));
      expect((await sttGatewayAudioXaddSeconds.get()).name).toBe('stt_gateway_audio_xadd_seconds');
      expect(await xaddCountFor(ia)).toBe(before.a + 2);
      expect(await xaddCountFor(ib)).toBe(before.b + 1);
    });

    it('a gauge names the running mode and its connection count (one series)', async () => {
      await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'pool', [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 3 });
      let values = (await sttGatewayAudioWriterConnections.get()).values;
      expect(values).toEqual([expect.objectContaining({ labels: { mode: 'pool' }, value: 3 })]);
      await service!.disconnect();

      conns.length = 0;
      await start({ [STT_AUDIO_WRITER_MODE_KEY]: 'autopipeline' });
      values = (await sttGatewayAudioWriterConnections.get()).values;
      expect(values).toEqual([expect.objectContaining({ labels: { mode: 'autopipeline' }, value: 1 })]);
    });
  });
});
