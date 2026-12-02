/**
 * TASK-1184 W11a (F-E14-1, lab E-14 §4.4/§6) — a Postgres primary whose NODE is lost.
 *
 * In the lab the VM under the CNPG primary was powered off. No RST ever arrived, so every pooled
 * socket to it stayed "open" until the kernel gave up (`tcp_retries2=15`, ~16 min). Queries on those
 * sockets never answered, the pool's slots stayed checked out, and every new request failed with
 * "timeout exceeded when trying to connect" for ~17 minutes — although the new primary was up at
 * +102 s.
 *
 * This reproduces it without Docker: a fake Postgres that completes the startup handshake and then
 * BLACK-HOLES (reads, never answers) — exactly what a dead peer looks like from the client. After the
 * "failover" new connections reach a server that answers `SELECT 1`.
 *
 * @vitest-environment node
 */
import net from 'node:net';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { resolvePgPoolResilienceOptions } from '../pool-resilience.js';

/** Build one backend message: type byte + int32 length (incl. itself) + body. */
function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(5);
  header.write(type, 0, 'ascii');
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

const AUTH_OK = message('R', Buffer.from([0, 0, 0, 0]));
const READY = message('Z', Buffer.from('I'));

/** `SELECT 1` → one int4 column `?column?` holding 1. */
function selectOneReply(): Buffer {
  const name = Buffer.from('?column?\0');
  const field = Buffer.alloc(18);
  field.writeInt32BE(0, 0); // table oid
  field.writeInt16BE(0, 4); // column attr
  field.writeInt32BE(23, 6); // int4
  field.writeInt16BE(4, 10); // typlen
  field.writeInt32BE(-1, 12); // typmod
  field.writeInt16BE(0, 16); // text format
  const count = Buffer.alloc(2);
  count.writeInt16BE(1, 0);
  const row = Buffer.alloc(2 + 4 + 1);
  row.writeInt16BE(1, 0);
  row.writeInt32BE(1, 2);
  row.write('1', 6, 'ascii');
  return Buffer.concat([message('T', Buffer.concat([count, name, field])), message('D', row), message('C', Buffer.from('SELECT 1\0')), READY]);
}

/**
 * A fake server. While `blackhole` is true every NEW connection is handshaken and then never answered
 * again (and keeps that fate after the flag flips — a socket to a dead node never recovers). Once it is
 * false, new connections answer simple queries.
 */
async function fakePostgres() {
  const state = { blackhole: true, accepted: 0 };
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    state.accepted += 1;
    const dead = state.blackhole;
    let started = false;
    let buffered = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (!started) {
        if (buffered.length < 8) return;
        const len = buffered.readInt32BE(0);
        if (buffered.length < len) return;
        const code = buffered.readInt32BE(4);
        buffered = buffered.subarray(len);
        if (code === 80877103) {
          socket.write('N'); // SSLRequest → no TLS
          return;
        }
        started = true;
        socket.write(Buffer.concat([AUTH_OK, READY]));
        return;
      }
      if (dead) return; // the peer is gone: bytes go in, nothing ever comes back
      while (buffered.length >= 5) {
        const type = String.fromCharCode(buffered[0]!);
        const len = buffered.readInt32BE(1);
        if (buffered.length < len + 1) return;
        buffered = buffered.subarray(len + 1);
        if (type === 'Q') socket.write(selectOneReply());
        if (type === 'X') socket.end();
      }
    });
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    state,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const QUERY_TIMEOUT_MS = 1_000;
const HUNG = Symbol('hung');
const within = <T>(p: Promise<T>, ms: number): Promise<T | typeof HUNG> =>
  Promise.race([p, new Promise<typeof HUNG>((resolve) => setTimeout(() => resolve(HUNG), ms).unref())]);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!().catch(() => undefined);
});

async function setup() {
  const server = await fakePostgres();
  const pool = new pg.Pool({
    host: '127.0.0.1',
    port: server.port,
    user: 'hope',
    database: 'hope',
    max: 1,
    ...resolvePgPoolResilienceOptions({ PRISMA_PG_QUERY_TIMEOUT_MS: String(QUERY_TIMEOUT_MS) }),
  } as pg.PoolConfig);
  pool.on('error', () => undefined);
  cleanups.push(() => server.close());
  cleanups.push(() => Promise.race([pool.end(), new Promise<void>((r) => setTimeout(r, 200))]));
  return { server, pool };
}

describe('pg pool against a black-holed primary (F-E14-1)', () => {
  it('a query on a socket to a dead peer fails within the client-side query timeout instead of hanging', async () => {
    const { pool } = await setup();
    const outcome = await within(
      pool.query('SELECT 1').then(
        () => 'answered',
        (error: Error) => error,
      ),
      QUERY_TIMEOUT_MS * 3,
    );
    expect(outcome).not.toBe(HUNG);
    expect(outcome).toBeInstanceOf(Error);
  });

  it('a checked-out client whose query timed out is NOT handed back to the next caller (the transaction path)', async () => {
    const { server, pool } = await setup();
    // `@prisma/adapter-pg` runs a transaction on `pool.connect()` and gives the client back with a
    // bare `release()` — no error — even after a query on it failed.
    const client = await pool.connect();
    client.on('error', () => undefined);
    const first = await within(
      client.query('SELECT 1').then(
        () => 'answered',
        (error: Error) => error,
      ),
      QUERY_TIMEOUT_MS * 3,
    );
    expect(first).toBeInstanceOf(Error);
    client.release();

    // The new primary is up: the next caller must reach it, not the dead socket.
    server.state.blackhole = false;
    await new Promise((r) => setTimeout(r, 50));
    const next = await within(
      pool.query('SELECT 1').then((r) => r.rows[0]),
      QUERY_TIMEOUT_MS * 3,
    );
    expect(next).toEqual({ '?column?': 1 });
    expect(server.state.accepted).toBe(2);
  });
});
