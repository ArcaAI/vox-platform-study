/**
 * TASK-1184 W11a (F-E14-1) — the checkpoint worker's raw `pg` pool (COPY; Prisma cannot COPY) drops
 * sockets to a lost primary like the Prisma pools do: TCP keepalive and a bounded connect, with the
 * values `@arcaai/database` declares. It deliberately carries NO client-side `query_timeout`: `pg`
 * arms that timer on COPY streams too, and a whole-table COPY legitimately outlives any
 * request-sized bound. A COPY TO only receives, so keepalive (not retransmission) is what detects a
 * dead server there.
 *
 * @vitest-environment node
 */
import { PG_CONNECTION_TIMEOUT_MS, PG_KEEPALIVE_INITIAL_DELAY_MS } from '@arcaai/database';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { createCheckpointPool } from '../checkpoint-pg';

const pools: Pool[] = [];
afterEach(async () => {
  while (pools.length) await pools.pop()!.end();
});

describe('createCheckpointPool (F-E14-1)', () => {
  it('turns on keepalive, bounds the connect, and matches the database package bounds — without a query timeout', () => {
    const pool = createCheckpointPool({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/db' });
    pools.push(pool);
    const options = (pool as unknown as { options: Record<string, unknown> }).options;
    expect(options).toMatchObject({
      max: 2,
      keepAlive: true,
      keepAliveInitialDelayMillis: PG_KEEPALIVE_INITIAL_DELAY_MS,
      connectionTimeoutMillis: PG_CONNECTION_TIMEOUT_MS,
      idleTimeoutMillis: 30_000,
      application_name: 'hope-checkpoint-worker',
    });
    expect(options.query_timeout).toBeUndefined();
  });
});
