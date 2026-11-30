/**
 * TASK-1184 W10b (F-E6-3, lab E-6 §6.3) — a Sentinel client must never stay dead after a failover.
 *
 * E-6: on one gateway pod the stream-ticket cache client stayed disconnected for minutes after each
 * Sentinel switch while its 27 siblings reconnected. Root cause, in ioredis 6:
 *
 *   1. the old primary goes away; the client reconnects and asks a Sentinel for the master
 *      (`SentinelConnector.connect` → `await this.resolve(...)`);
 *   2. while that resolve is in flight, `+switch-master` reaches the FailoverDetector still
 *      subscribed for the PREVIOUS connection, which calls `connector.disconnect()`
 *      (`connecting = false`);
 *   3. the resolve returns, `connect()` sees `!this.connecting` and throws "Connection is closed.";
 *   4. `Redis._connect` treats a rejected connector as final: `setStatus('end')`. No close event,
 *      no `retryStrategy`, no reconnect — ever.
 *
 * These tests drive a REAL ioredis client against a fake Sentinel on 127.0.0.1, so they pin the
 * library behaviour the fix depends on, not a mock of it.
 */
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type Redis from 'ioredis';
import { createRedisClient } from '../connection/redis-client.factory';
import { parseRedisConnectionSpec } from '../connection/redis-connection-spec';

/** A RESP-speaking stand-in for a Sentinel: answers `+OK`, except master lookups, which it can hold. */
class FakeSentinel {
  readonly server: net.Server;
  readonly sockets = new Set<net.Socket>();
  /** Every `SENTINEL get-master-addr-by-name` received. */
  lookups = 0;
  /** While set, master lookups are parked here instead of answered. */
  holding = false;
  private parked: net.Socket[] = [];

  constructor(private readonly masterPort: number) {
    this.server = net.createServer((socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => this.onData(socket, chunk.toString('utf8')));
    });
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return (this.server.address() as net.AddressInfo).port;
  }

  /** Answer every parked lookup with the master address. */
  release(): void {
    this.holding = false;
    for (const socket of this.parked.splice(0)) this.answerLookup(socket);
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private onData(socket: net.Socket, data: string): void {
    // One RESP array per command; ioredis may pipeline several in one chunk.
    for (const command of data.split(/(?=^\*\d+\r\n)/m).filter(Boolean)) {
      if (/get-master-addr-by-name/i.test(command)) {
        this.lookups += 1;
        if (this.holding) this.parked.push(socket);
        else this.answerLookup(socket);
      } else if (/\bsentinels\b/i.test(command)) {
        socket.write('*0\r\n');
      } else {
        socket.write('+OK\r\n');
      }
    }
  }

  private answerLookup(socket: net.Socket): void {
    const port = String(this.masterPort);
    socket.write(`*2\r\n$9\r\n127.0.0.1\r\n$${port.length}\r\n${port}\r\n`);
  }
}

/** A port with nothing listening: the resolved "master" refuses, so the client stays in its reconnect loop. */
async function closedPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return condition();
}

/** What the FailoverDetector of the previous connection does on `+switch-master`. */
function switchMasterDetected(client: Redis): void {
  (client as unknown as { connector: { disconnect(): void } }).connector.disconnect();
}

describe('createRedisClient — Sentinel failover mid-resolve (TASK-1184 W10b, F-E6-3)', () => {
  let sentinel: FakeSentinel | undefined;
  let client: Redis | undefined;

  afterEach(async () => {
    client?.disconnect();
    client = undefined;
    await sentinel?.close();
    sentinel = undefined;
  });

  async function clientMidResolve(): Promise<{ sentinel: FakeSentinel; client: Redis }> {
    sentinel = new FakeSentinel(await closedPort());
    sentinel.holding = true;
    const port = await sentinel.listen();
    const spec = parseRedisConnectionSpec({ REDIS_MODE: 'sentinel', REDIS_ENDPOINTS: `127.0.0.1:${port}`, REDIS_SENTINEL_NAME: 'hope' });
    client = createRedisClient(spec, 'command', { connectionName: 'w10b-test', overrides: { connectTimeout: 500 } });
    client.on('error', () => undefined);
    expect(await waitFor(() => sentinel!.lookups === 1, 2_000)).toBe(true);
    return { sentinel, client };
  }

  it('a +switch-master that lands while the client is resolving the master does not end the client: it resolves again', async () => {
    const { sentinel, client } = await clientMidResolve();

    switchMasterDetected(client);
    sentinel.release();

    // Without the fix: status 'end', exactly one lookup, forever.
    expect(await waitFor(() => sentinel.lookups >= 2, 3_000)).toBe(true);
    expect(client.status).not.toBe('end');
  });

  it("a caller's own disconnect() is final: the client is not revived", async () => {
    const { sentinel, client } = await clientMidResolve();

    client.disconnect();
    sentinel.release();

    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(client.status).toBe('end');
    expect(sentinel.lookups).toBe(1);
  });
});
