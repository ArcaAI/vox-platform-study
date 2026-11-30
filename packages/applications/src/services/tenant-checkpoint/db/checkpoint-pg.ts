import { Pool } from 'pg';
import type { SqlQuery } from '../contracts';

/** Direct (un-pooled) connection for COPY; Prisma cannot COPY. Worker process only, max 2. */
export function createCheckpointPool(env: NodeJS.ProcessEnv = process.env): Pool {
  const url = env.DIRECT_URL?.trim() || env.DATABASE_URL?.trim();
  if (!url) throw new Error('checkpoint worker needs DIRECT_URL or DATABASE_URL');
  // TASK-1184 W11a (F-E14-1): TCP keepalive + a bounded connect so sockets to a lost primary are
  // dropped; the values mirror `@arcaai/database`'s PG_KEEPALIVE_INITIAL_DELAY_MS /
  // PG_CONNECTION_TIMEOUT_MS (a service may not import that package's runtime; the test pins parity).
  // No client-side `query_timeout`: pg arms it on COPY streams too, and a whole-table COPY
  // legitimately outlives any request-sized bound.
  return new Pool({
    connectionString: url,
    max: 2,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'hope-checkpoint-worker',
  });
}

export function sqlQueryOver(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }): SqlQuery {
  return async <T>(sql: string, params: readonly unknown[] = []) => (await client.query(sql, [...params])).rows as T[];
}
