import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * TASK-1184 W1 (OD-7, OD-9) — one client factory per role, for every mode.
 * The ioredis constructors are captured so the test asserts the OPTIONS each
 * role/mode produces — the contract — without opening a socket.
 */
const constructed: Array<{ kind: 'redis' | 'cluster'; args: unknown[] }> = [];

vi.mock('ioredis', () => {
  class FakeRedis {
    commandQueue = { length: 0 };
    offlineQueue = { length: 0 };
    constructor(...args: unknown[]) {
      constructed.push({ kind: 'redis', args });
    }
    sendCommand(): Promise<unknown> {
      return Promise.resolve('OK');
    }
    static Cluster = class FakeCluster {
      commandQueue = { length: 0 };
      offlineQueue = { length: 0 };
      sent: string[] = [];
      handlers: Record<string, Array<(...a: unknown[]) => void>> = {};
      refreshSlotsCache = vi.fn((cb?: () => void) => cb?.());
      constructor(...args: unknown[]) {
        constructed.push({ kind: 'cluster', args });
      }
      on(event: string, listener: (...a: unknown[]) => void) {
        (this.handlers[event] ??= []).push(listener);
        return this;
      }
      emit(event: string, ...a: unknown[]) {
        for (const h of this.handlers[event] ?? []) h(...a);
      }
      sendCommand(command: { name: string }) {
        this.sent.push(command.name);
        return Promise.resolve('OK');
      }
    };
  }
  return { default: FakeRedis, Redis: FakeRedis };
});

import {
  audioWriterBacklog,
  bullmqConnection,
  COMMAND_TIMEOUT_MS,
  createAudioWriter,
  createRedisClient,
  DEFAULT_AUDIO_WRITER_MAX_QUEUED,
  installDeadLinkRecycle,
  installEndRevival,
  DEFAULT_BLOCKING_TIMEOUT_MS,
  RECONNECT_MAX_DELAY_MS,
  reconnectDelayMs,
  reconnectForever,
  isAudioWriterSaturated,
  isRedisCommandTimeout,
  reconnectOnReadOnly,
} from '../connection/redis-client.factory';
import { parseRedisConnectionSpec, standaloneRedisSpec } from '../connection/redis-connection-spec';

const STANDALONE = standaloneRedisSpec({ host: 'hope-redis', port: 6379, password: 'p' });
const SENTINEL = parseRedisConnectionSpec(
  { REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 's0:26379,s1:26379', REDIS_SENTINEL_NAME: 'hope', REDIS_TLS: 'true' },
  { password: 'data', sentinelPassword: 'sent' },
);
const CLUSTER = parseRedisConnectionSpec(
  { REDIS_MODE: 'cluster', REDIS_ENDPOINTS: 'c0:6379,c1:6379', REDIS_TLS: 'true', REDIS_NAT_MAP: '10.0.0.1:6379=lab:30001' },
  { password: 'data' },
);

function lastOptions(): Record<string, any> {
  const last = constructed.at(-1)!;
  return (last.kind === 'redis' ? last.args[0] : last.args[1]) as Record<string, any>;
}

beforeEach(() => {
  constructed.length = 0;
});

describe('reconnectOnReadOnly', () => {
  it('returns 2 (reconnect AND resend) on READONLY — the demoted-primary signal after failover', () => {
    expect(reconnectOnReadOnly(new Error("READONLY You can't write against a read only replica."))).toBe(2);
  });
  it('does not reconnect on any other error', () => {
    expect(reconnectOnReadOnly(new Error('WRONGTYPE Operation against a key'))).toBe(false);
  });
});

describe('createRedisClient — standalone (backward compatible)', () => {
  it('command: today’s address, finite per-request retries, READONLY handling', () => {
    createRedisClient(STANDALONE, 'command', { connectionName: 'hope-cache' });
    const opts = lastOptions();
    expect(constructed.at(-1)!.kind).toBe('redis');
    expect(opts).toMatchObject({ host: 'hope-redis', port: 6379, password: 'p', maxRetriesPerRequest: 3, connectionName: 'hope-cache' });
    expect(opts.reconnectOnError).toBe(reconnectOnReadOnly);
    expect(opts.sentinels).toBeUndefined();
    expect(opts.tls).toBeUndefined();
  });

  it('blocking-reader: unlimited per-request retries, a client-side blockingTimeout', () => {
    createRedisClient(STANDALONE, 'blocking-reader');
    expect(lastOptions()).toMatchObject({ maxRetriesPerRequest: null, blockingTimeout: DEFAULT_BLOCKING_TIMEOUT_MS });
  });

  it('pubsub: unlimited per-request retries (subscriber mode)', () => {
    createRedisClient(STANDALONE, 'pubsub');
    expect(lastOptions()).toMatchObject({ maxRetriesPerRequest: null });
  });

  it('caller overrides win over role defaults, but never the topology', () => {
    createRedisClient(STANDALONE, 'command', { overrides: { maxRetriesPerRequest: 7, lazyConnect: true, host: 'evil' } as never });
    expect(lastOptions()).toMatchObject({ maxRetriesPerRequest: 7, lazyConnect: true, host: 'hope-redis' });
  });
});

describe('createRedisClient — sentinel', () => {
  it('connects through the Sentinels to the master set, with TLS for both hops and the sentinel password', () => {
    createRedisClient(SENTINEL, 'command');
    const opts = lastOptions();
    expect(constructed.at(-1)!.kind).toBe('redis');
    expect(opts).toMatchObject({
      sentinels: [
        { host: 's0', port: 26379 },
        { host: 's1', port: 26379 },
      ],
      name: 'hope',
      role: 'master',
      password: 'data',
      sentinelPassword: 'sent',
      enableTLSForSentinelMode: true,
      failoverDetector: true,
    });
    expect(opts.tls).toEqual({});
    expect(opts.sentinelTLS).toEqual({});
    expect(opts.host).toBeUndefined();
    expect(opts.reconnectOnError).toBe(reconnectOnReadOnly);
  });
});

describe('createRedisClient — sentinel ACL user', () => {
  it('passes the Sentinel username to ioredis as sentinelUsername', () => {
    const spec = parseRedisConnectionSpec(
      { REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 's0:26379', REDIS_SENTINEL_NAME: 'hope', REDIS_SENTINEL_USERNAME: 'sentinel' },
      { password: 'data', sentinelPassword: 'sent' },
    );
    createRedisClient(spec, 'command');
    expect(lastOptions()).toMatchObject({ sentinelUsername: 'sentinel', sentinelPassword: 'sent', password: 'data' });
  });

  it('sends no sentinelUsername when none is configured', () => {
    createRedisClient(SENTINEL, 'command');
    expect(lastOptions()).not.toHaveProperty('sentinelUsername');
  });

  it('a caller override cannot replace the Sentinel username', () => {
    const spec = parseRedisConnectionSpec(
      { REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: 's0:26379', REDIS_SENTINEL_NAME: 'hope', REDIS_SENTINEL_USERNAME: 'sentinel' },
      { sentinelPassword: 'sent' },
    );
    createRedisClient(spec, 'command', { overrides: { sentinelUsername: 'other' } });
    expect(lastOptions().sentinelUsername).toBe('sentinel');
  });
});

describe('createRedisClient — cluster', () => {
  it('W5b (§5.2): every cluster role refuses a cross-slot multi-key command client-side', async () => {
    const roles = ['command', 'blocking-reader', 'pubsub', 'bullmq'] as const;
    const clients = [...roles.map((role) => createRedisClient(CLUSTER, role)), createAudioWriter(CLUSTER).client, bullmqConnection(CLUSTER)];
    for (const client of clients) {
      const cmd = { name: 'eval', getKeys: () => ['refresh-token:a', 'refresh-token-consumed:a'] };
      await expect((client as any).sendCommand(cmd)).rejects.toThrow(/CROSSSLOT/);
      await expect((client as any).sendCommand({ name: 'eval', getKeys: () => ['x:{a}:1', 'x:{a}:2'] })).resolves.toBe('OK');
    }
  });

  it('builds a Redis.Cluster over the seeds with natMap, a hostname-preserving dnsLookup under TLS, and role options per node', () => {
    createRedisClient(CLUSTER, 'blocking-reader');
    const last = constructed.at(-1)!;
    expect(last.kind).toBe('cluster');
    expect(last.args[0]).toEqual([
      { host: 'c0', port: 6379 },
      { host: 'c1', port: 6379 },
    ]);
    const opts = last.args[1] as Record<string, any>;
    expect(opts.natMap).toEqual({ '10.0.0.1:6379': { host: 'lab', port: 30001 } });
    expect(typeof opts.dnsLookup).toBe('function');
    const cb = vi.fn();
    opts.dnsLookup('clustercfg.example', cb);
    expect(cb).toHaveBeenCalledWith(null, 'clustercfg.example');
    expect(opts.redisOptions).toMatchObject({ password: 'data', tls: {}, maxRetriesPerRequest: null, blockingTimeout: DEFAULT_BLOCKING_TIMEOUT_MS });
    expect(opts.redisOptions.reconnectOnError).toBe(reconnectOnReadOnly);
  });
});

describe('createAudioWriter (OD-9)', () => {
  it('one connection, order-preserving offline queue, autopipelining OFF until experiment E-2', () => {
    const writer = createAudioWriter(STANDALONE);
    expect(constructed).toHaveLength(1);
    expect(lastOptions()).toMatchObject({ maxRetriesPerRequest: null, enableAutoPipelining: false, enableOfflineQueue: true });
    expect(writer.maxQueuedCommands).toBe(DEFAULT_AUDIO_WRITER_MAX_QUEUED);
  });

  it('autopipelining is an explicit opt-in', () => {
    createAudioWriter(STANDALONE, { enableAutoPipelining: true });
    expect(lastOptions().enableAutoPipelining).toBe(true);
  });

  it('is bounded: the backlog is offline + in-flight commands, saturated at the cap', () => {
    const writer = createAudioWriter(STANDALONE, { maxQueuedCommands: 10 });
    const client = writer.client as unknown as { commandQueue: { length: number }; offlineQueue: { length: number } };
    client.offlineQueue.length = 6;
    client.commandQueue.length = 3;
    expect(audioWriterBacklog(writer.client)).toBe(9);
    expect(isAudioWriterSaturated(writer)).toBe(false);
    client.commandQueue.length = 4;
    expect(isAudioWriterSaturated(writer)).toBe(true);
  });

  it('refuses a non-positive bound', () => {
    expect(() => createAudioWriter(STANDALONE, { maxQueuedCommands: 0 })).toThrow(/maxQueuedCommands/);
  });
});

describe('bullmqConnection', () => {
  it('standalone/sentinel: plain ioredis options BullMQ can duplicate (maxRetriesPerRequest null, no keyPrefix)', () => {
    const standalone = bullmqConnection(STANDALONE) as Record<string, any>;
    expect(standalone).toMatchObject({ host: 'hope-redis', port: 6379, password: 'p', maxRetriesPerRequest: null });
    expect(standalone.keyPrefix).toBeUndefined();
    expect(constructed).toHaveLength(0);

    const sentinel = bullmqConnection(SENTINEL) as Record<string, any>;
    expect(sentinel).toMatchObject({ name: 'hope', sentinelPassword: 'sent', maxRetriesPerRequest: null });
    expect(sentinel.reconnectOnError).toBe(reconnectOnReadOnly);
  });

  it('cluster: a Cluster instance (BullMQ cannot build one from options)', () => {
    bullmqConnection(CLUSTER);
    expect(constructed.at(-1)!.kind).toBe('cluster');
    expect((constructed.at(-1)!.args[1] as Record<string, any>).redisOptions).toMatchObject({ maxRetriesPerRequest: null });
  });
});

/**
 * TASK-1184 W8 F7 (OD-W7-45, lab E-8) — a gateway partitioned from Valkey (packets dropped both ways,
 * the socket never closes) HUNG on every command: the `command` role had no per-command deadline, so
 * the store-unavailable path (503 + Retry-After / WS 1013) never fired. The `command` role now carries
 * a transport deadline; the roles whose commands legitimately wait (blocking reads, subscriber,
 * BullMQ, the order-preserving audio writer) do not.
 */
describe('command timeout (TASK-1184 W8 F7)', () => {
  it('is a transport bound of a few seconds: far above a normal command, below the SDK’s 10 s connect window', () => {
    expect(COMMAND_TIMEOUT_MS).toBeGreaterThanOrEqual(2_000);
    expect(COMMAND_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
  });

  it('command role: carries commandTimeout in every mode (standalone, sentinel, cluster per node)', () => {
    expect(COMMAND_TIMEOUT_MS).toEqual(expect.any(Number));
    createRedisClient(STANDALONE, 'command');
    expect(lastOptions().commandTimeout).toBe(COMMAND_TIMEOUT_MS);
    createRedisClient(SENTINEL, 'command');
    expect(lastOptions().commandTimeout).toBe(COMMAND_TIMEOUT_MS);
    createRedisClient(CLUSTER, 'command');
    expect(lastOptions().redisOptions.commandTimeout).toBe(COMMAND_TIMEOUT_MS);
  });

  it('blocking-reader, pubsub, bullmq and the audio writer get NO commandTimeout', () => {
    createRedisClient(STANDALONE, 'blocking-reader');
    expect(lastOptions()).not.toHaveProperty('commandTimeout');
    createRedisClient(STANDALONE, 'pubsub');
    expect(lastOptions()).not.toHaveProperty('commandTimeout');
    expect(bullmqConnection(STANDALONE)).not.toHaveProperty('commandTimeout');
    createAudioWriter(STANDALONE);
    expect(lastOptions()).not.toHaveProperty('commandTimeout');
    createRedisClient(CLUSTER, 'blocking-reader');
    expect(lastOptions().redisOptions).not.toHaveProperty('commandTimeout');
  });

  it('isRedisCommandTimeout recognises ioredis’ "Command timed out" rejection and nothing else', () => {
    expect(isRedisCommandTimeout(new Error('Command timed out'))).toBe(true);
    expect(isRedisCommandTimeout(new Error('Connection is closed.'))).toBe(false);
    expect(isRedisCommandTimeout(new Error('LOADING Redis is loading the dataset in memory'))).toBe(false);
    expect(isRedisCommandTimeout('Command timed out')).toBe(false);
    expect(isRedisCommandTimeout(null)).toBe(false);
  });
});

// TASK-1184 E-8 r3 (2026-11-24): after a 2-min partition healed, the session-state store's own
// `command` connection kept timing out for 96 s (TCP retransmit backoff on a socket nobody recycled)
// while the cache's — which recycles itself — answered at once. Every `command`-role client now drops
// a dead socket on a command timeout so ioredis reconnects at once.
describe('installDeadLinkRecycle (command role)', () => {
  const timedOut = () => Object.assign(new Error('Command timed out'));
  const fakeClient = (outcome: () => Promise<unknown>, status = 'ready') => {
    const client = {
      status,
      stream: {}, // a ready ioredis client always holds its current socket
      disconnect: vi.fn(),
      sendCommand: vi.fn(() => outcome()),
    };
    return client;
  };

  it('a timed-out command drops the socket (reconnect) and still rejects to the caller', async () => {
    const client = fakeClient(() => Promise.reject(timedOut()));
    installDeadLinkRecycle(client as never);
    await expect(client.sendCommand({} as never)).rejects.toThrow('Command timed out');
    await Promise.resolve();
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('any other failure, or a success, leaves the socket alone', async () => {
    const failing = fakeClient(() => Promise.reject(new Error('WRONGTYPE')));
    installDeadLinkRecycle(failing as never);
    await expect(failing.sendCommand({} as never)).rejects.toThrow('WRONGTYPE');
    const ok = fakeClient(() => Promise.resolve('OK'));
    installDeadLinkRecycle(ok as never);
    await expect(ok.sendCommand({} as never)).resolves.toBe('OK');
    await Promise.resolve();
    expect(failing.disconnect).not.toHaveBeenCalled();
    expect(ok.disconnect).not.toHaveBeenCalled();
  });

  it('does not recycle a client that is not ready (already reconnecting): one recycle per dead link', async () => {
    const client = fakeClient(() => Promise.reject(timedOut()), 'reconnecting');
    installDeadLinkRecycle(client as never);
    await expect(client.sendCommand({} as never)).rejects.toThrow();
    await Promise.resolve();
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  // F-E6-16 (lab E-6 r11): a command written on the OLD socket times out after the client has
  // already reconnected to the new primary. Recycling then killed the healthy new socket, and with a
  // wait every second the stale timeouts kept the durability client off the new primary for 100–150 s.
  describe('F-E6-16 — only a timeout on the CURRENT socket is a dead link', () => {
    const deferred = () => {
      let reject!: (e: Error) => void;
      const promise = new Promise<unknown>((_, rej) => {
        reject = rej;
      });
      return { promise, reject };
    };
    const switchable = () => {
      const pending = deferred();
      const client = { status: 'ready', stream: { id: 'old' } as object | undefined, disconnect: vi.fn(), sendCommand: vi.fn(() => pending.promise) };
      return { client, pending };
    };

    it('a command sent on the old socket, timing out after a reconnect, leaves the new socket alone', async () => {
      const { client, pending } = switchable();
      installDeadLinkRecycle(client as never);
      const sent = client.sendCommand({} as never);
      client.stream = { id: 'new' }; // reconnected: a fresh, healthy socket
      pending.reject(timedOut());
      await expect(sent).rejects.toThrow('Command timed out');
      await Promise.resolve();
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('a command queued while not ready, timing out once ready, leaves the socket alone', async () => {
      const { client, pending } = switchable();
      client.status = 'reconnecting';
      installDeadLinkRecycle(client as never);
      const sent = client.sendCommand({} as never);
      client.status = 'ready';
      pending.reject(timedOut());
      await expect(sent).rejects.toThrow('Command timed out');
      await Promise.resolve();
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('ioredis replaying an already timed-out command on the new socket leaves that socket alone', async () => {
      // On `ready` ioredis flushes its offline queue through `sendCommand` again, with the SAME
      // Command object; one whose deadline already passed rejects at once (lab repro, 3 of 8 runs).
      const command = { name: 'WAITAOF' };
      const client = {
        status: 'reconnecting',
        stream: undefined as object | undefined,
        disconnect: vi.fn(),
        sendCommand: vi.fn((): Promise<unknown> => Promise.reject(timedOut())),
      };
      installDeadLinkRecycle(client as never);
      await expect(client.sendCommand(command as never)).rejects.toThrow('Command timed out'); // queued offline, deadline passed
      client.status = 'ready';
      client.stream = { id: 'new' };
      await expect(client.sendCommand(command as never)).rejects.toThrow('Command timed out'); // the replay
      await Promise.resolve();
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('a command sent and timed out on the same ready socket still recycles it', async () => {
      const { client, pending } = switchable();
      installDeadLinkRecycle(client as never);
      const sent = client.sendCommand({} as never);
      pending.reject(timedOut());
      await expect(sent).rejects.toThrow('Command timed out');
      await Promise.resolve();
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });
  });

  it('createRedisClient installs it on the command role only', () => {
    const command = createRedisClient(STANDALONE, 'command') as unknown as { sendCommand: unknown };
    const blocking = createRedisClient(STANDALONE, 'blocking-reader') as unknown as { sendCommand: unknown };
    const proto = Object.getPrototypeOf(blocking).sendCommand;
    expect(blocking.sendCommand).toBe(proto);
    expect(command.sendCommand).not.toBe(proto);
  });
});

// TASK-1184 W10b (F-E6-3, lab E-6 §6.3) — no gateway client may stop reconnecting.
// Lab E-13 r9 F-E13-16: after a VM power-off the api's Cluster clients timed out for 15+ min. A
// Cluster has no socket of its own, so the dead-link recycle never fired: the node connection kept
// its dead socket (no RST), and ioredis re-reads the slot map only on MOVED / ASK or a node error.
describe('F-E13-16 — Cluster: a timed-out command recycles its node connection and re-reads the slot map', () => {
  const timedOut = () => new Error('Command timed out');
  const fakeNode = (outcome: () => Promise<unknown>) => ({
    status: 'ready',
    stream: {},
    disconnect: vi.fn(),
    sendCommand: vi.fn(() => outcome()),
  });

  it('every node the Cluster adds gets the dead-link recycle, and a timeout refreshes the slot map', async () => {
    const cluster = createRedisClient(CLUSTER, 'command') as any;
    const node = fakeNode(() => Promise.reject(timedOut()));
    cluster.emit('+node', node, 'c0:6379');

    await expect(node.sendCommand({} as never)).rejects.toThrow('Command timed out');
    await Promise.resolve();
    expect(node.disconnect).toHaveBeenCalledWith(true);
    expect(cluster.refreshSlotsCache).toHaveBeenCalledTimes(1);
  });

  it('a burst of timeouts refreshes the slot map once per command deadline, not once per command', async () => {
    vi.useFakeTimers();
    try {
      const cluster = createRedisClient(CLUSTER, 'command') as any;
      const node = fakeNode(() => Promise.reject(timedOut()));
      cluster.emit('+node', node, 'c0:6379');
      for (let i = 0; i < 5; i++) await expect(node.sendCommand({} as never)).rejects.toThrow();
      expect(cluster.refreshSlotsCache).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(COMMAND_TIMEOUT_MS + 1);
      await expect(node.sendCommand({} as never)).rejects.toThrow();
      expect(cluster.refreshSlotsCache).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('other errors and successes neither recycle nor refresh', async () => {
    const cluster = createRedisClient(CLUSTER, 'command') as any;
    const failing = fakeNode(() => Promise.reject(new Error('WRONGTYPE')));
    const ok = fakeNode(() => Promise.resolve('OK'));
    cluster.emit('+node', failing, 'c0:6379');
    cluster.emit('+node', ok, 'c1:6379');
    await expect(failing.sendCommand({} as never)).rejects.toThrow('WRONGTYPE');
    await expect(ok.sendCommand({} as never)).resolves.toBe('OK');
    await Promise.resolve();
    expect(failing.disconnect).not.toHaveBeenCalled();
    expect(cluster.refreshSlotsCache).not.toHaveBeenCalled();
  });
});

describe('reconnect forever (TASK-1184 W10b)', () => {
  it('a caller retryStrategy that gives up is overridden by the capped backoff; one that answers keeps its delay', () => {
    createRedisClient(STANDALONE, 'command', { overrides: { retryStrategy: (times) => (times > 3 ? null : times * 100) } });
    const { retryStrategy } = lastOptions();
    expect(retryStrategy(2)).toBe(200);
    for (const times of [4, 10, 1_000]) {
      const delay = retryStrategy(times);
      expect(typeof delay).toBe('number');
      expect(delay).toBeLessThanOrEqual(RECONNECT_MAX_DELAY_MS);
    }
  });

  it('a strategy that throws still yields a delay', () => {
    const strategy = reconnectForever(() => {
      throw new Error('boom');
    });
    expect(strategy(1)).toBe(reconnectDelayMs(1));
  });

  it('a caller sentinelRetryStrategy cannot end the Sentinel resolve loop either', () => {
    createRedisClient(SENTINEL, 'command', { overrides: { sentinelRetryStrategy: () => null } });
    expect(typeof lastOptions().sentinelRetryStrategy(5)).toBe('number');
  });

  it("no caller strategy: ioredis' own capped default (which never gives up) is kept", () => {
    createRedisClient(SENTINEL, 'command');
    expect(lastOptions().retryStrategy).toBeUndefined();
    expect(lastOptions().sentinelRetryStrategy).toBeUndefined();
  });

  it('the capped backoff grows and stops at the cap', () => {
    expect(reconnectDelayMs(1)).toBe(50);
    expect(reconnectDelayMs(2)).toBe(100);
    expect(reconnectDelayMs(50)).toBe(RECONNECT_MAX_DELAY_MS);
  });
});

describe('installEndRevival (TASK-1184 W10b)', () => {
  class FakeClient extends EventEmitter {
    status = 'ready';
    connects = 0;
    connect = vi.fn(async () => {
      this.connects += 1;
      this.status = 'connecting';
    });
    disconnect = vi.fn((_reconnect?: boolean) => {
      this.end();
    });
    quit = vi.fn(async () => {
      this.end();
      return 'OK';
    });
    /** ioredis ends the client (status, then the event). */
    end() {
      this.status = 'end';
      this.emit('end');
    }
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reconnects a client ioredis ended on its own, after the retry delay, every time it ends again', async () => {
    const client = new FakeClient();
    installEndRevival(client as never, () => 100);
    client.end();
    await vi.advanceTimersByTimeAsync(99);
    expect(client.connects).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.connects).toBe(1);

    client.end(); // the revival attempt itself failed the same way
    await vi.advanceTimersByTimeAsync(100);
    expect(client.connects).toBe(2);
  });

  it('never revives a client the caller closed with quit() or disconnect()', async () => {
    const quitted = new FakeClient();
    installEndRevival(quitted as never, () => 100);
    await quitted.quit();
    const disconnected = new FakeClient();
    installEndRevival(disconnected as never, () => 100);
    disconnected.disconnect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(quitted.connects).toBe(0);
    expect(disconnected.connects).toBe(0);
  });

  it('a reconnect-disconnect (disconnect(true)) is not a caller close', async () => {
    const client = new FakeClient();
    installEndRevival(client as never, () => 100);
    client.disconnect(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(client.connects).toBe(1);
  });

  it('leaves a narrow test double that is not an event emitter alone', () => {
    const command = createRedisClient(SENTINEL, 'command') as unknown as Record<string, unknown>;
    const proto = Object.getPrototypeOf(command);
    // The narrow FakeRedis here has no `on`, so the factory leaves it alone rather than throwing.
    expect(command.quit).toBe(proto.quit);
  });
});
