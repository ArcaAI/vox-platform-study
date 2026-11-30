/**
 * Dead-peer resilience for every `pg.Pool` the gateway and the TS workers build.
 *
 * ============================================================================
 * WHY THIS EXISTS (TASK-1184 W11a, F-E14-1, owner decision OD-W7-54)
 * ============================================================================
 * Lab E-14 powered off the VM under the CNPG Postgres primary. CNPG promoted a
 * new primary at +102 s, but hope-api kept failing for ~17 minutes: no RST
 * ever arrives from a powered-off node, so every pooled socket to it stayed
 * "open" until the kernel gave up retransmitting (`tcp_retries2=15`). The
 * queries on those sockets never answered, the pool's slots never came back,
 * and every new request failed with "timeout exceeded when trying to connect".
 * A pod kill does not show this — the server resets its sockets.
 *
 * Four bounds close it, each covering a different socket state:
 *
 * | Socket state | What drops it | Bound |
 * |---|---|---|
 * | idle in the pool | TCP keepalive; the idle timeout at the latest | {@link PG_KEEPALIVE_INITIAL_DELAY_MS}, {@link PG_IDLE_TIMEOUT_MS} |
 * | busy, query sent | the CLIENT-side `query_timeout` + {@link DeadPeerAwareClient} | {@link PG_QUERY_TIMEOUT_MS_DEFAULT} |
 * | a waiter for a slot / a new connection | `connectionTimeoutMillis` | {@link PG_CONNECTION_TIMEOUT_MS} |
 *
 * Keepalive alone is NOT enough: while a sent query is unacknowledged the
 * kernel is retransmitting, keepalive probes are not sent, and only
 * `tcp_retries2` (or `TCP_USER_TIMEOUT`, which Node does not expose) ends it.
 * That is the busy case, so it needs a client-side timer. A server-side
 * `statement_timeout` cannot help there either — the server is gone.
 *
 * Why no `statement_timeout` at all: `pg` sends it as a STARTUP parameter, and
 * PgBouncer refuses unknown startup parameters unless they are listed in
 * `ignore_startup_parameters` — a pooler cutover would fail every connect. A
 * server-side ceiling belongs on the role (`ALTER ROLE … SET statement_timeout`).
 *
 * ## Configuration tier
 * These are BOOTSTRAP transport settings: they govern the socket that reaches
 * the database, so they cannot come from the database. Only the query timeout
 * is an env var (`PRISMA_PG_QUERY_TIMEOUT_MS`, registry key
 * `prisma.pgQueryTimeoutMs`), because it is the only one a workload may
 * legitimately need to raise (a long report query); the other three are socket
 * mechanics with one correct value each, like the readiness probe constants.
 *
 * @module @arcaai/database/pool-resilience
 */

import pg from 'pg';

/**
 * TCP keepalive idle time before the first probe. `pg` passes it to
 * `socket.setKeepAlive(true, ms)`; on Linux libuv also sets the probe interval
 * (1 s) and count (10), so a dead IDLE socket is detected ~20 s in. Kernels or
 * runtimes that keep the system interval (75 s × 9) are still bounded by
 * {@link PG_IDLE_TIMEOUT_MS}.
 */
export const PG_KEEPALIVE_INITIAL_DELAY_MS = 10_000;

/**
 * How long `pool.connect()` waits for a slot or a new connection's handshake.
 * Unchanged from the value the client already used (TASK-993 sized the HTTP
 * reservation against it).
 */
export const PG_CONNECTION_TIMEOUT_MS = 5_000;

/**
 * An idle pooled connection is closed after this long. Was 300 s: a dead idle
 * socket the keepalive did not catch then survived five minutes. 30 s keeps the
 * reconnect churn negligible (one handshake per idle slot per 30 s) and bounds
 * the worst case to the ~30 s the owner asked for.
 */
export const PG_IDLE_TIMEOUT_MS = 30_000;

/** The env var that overrides {@link PG_QUERY_TIMEOUT_MS_DEFAULT}. */
export const PRISMA_PG_QUERY_TIMEOUT_MS_ENV = 'PRISMA_PG_QUERY_TIMEOUT_MS';

/**
 * Client-side ceiling on one query, from send to the last byte of its reply.
 * Every gateway query is a request-path or queue-job query; none legitimately
 * runs for 30 s, and one that hangs that long on a dead primary is the defect.
 */
export const PG_QUERY_TIMEOUT_MS_DEFAULT = 30_000;
/** Below 1 s a busy-but-healthy database would start failing ordinary queries. */
export const PG_QUERY_TIMEOUT_MS_MIN = 1_000;
/** Above 10 min the bound stops being a bound (`tcp_retries2=15` is ~15 min). */
export const PG_QUERY_TIMEOUT_MS_MAX = 600_000;

/** `pg`'s own message for an expired `query_timeout` (`pg/lib/client.js`). Pinned by the black-hole test. */
const QUERY_READ_TIMEOUT_MESSAGE = 'Query read timeout';

/**
 * Parse `PRISMA_PG_QUERY_TIMEOUT_MS`. Unset or blank → the default; anything
 * that is not an integer inside [{@link PG_QUERY_TIMEOUT_MS_MIN},
 * {@link PG_QUERY_TIMEOUT_MS_MAX}] is a hard error (as `PRISMA_PG_MAX` is),
 * never a silent fallback — a typo must not quietly reopen F-E14-1.
 */
export function resolvePgQueryTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[PRISMA_PG_QUERY_TIMEOUT_MS_ENV];
  if (raw === undefined || raw.trim() === '') return PG_QUERY_TIMEOUT_MS_DEFAULT;
  const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < PG_QUERY_TIMEOUT_MS_MIN || value > PG_QUERY_TIMEOUT_MS_MAX) {
    throw new Error(
      `${PRISMA_PG_QUERY_TIMEOUT_MS_ENV} must be an integer number of milliseconds in [${PG_QUERY_TIMEOUT_MS_MIN}, ${PG_QUERY_TIMEOUT_MS_MAX}]; got ${JSON.stringify(raw)}`,
    );
  }
  return value;
}

/**
 * A `pg.Client` that destroys its socket when a query read-times out.
 *
 * `pg` only REJECTS the query on `query_timeout`; the client stays "queryable"
 * with the dead query still active. `pool.query()` then releases it with the
 * error and the pool drops it — but `@prisma/adapter-pg` runs every
 * transaction on `pool.connect()` and gives the client back with a bare
 * `release()` after commit/rollback, so a client whose query died on a dead
 * peer went BACK into the pool and poisoned the next caller for another full
 * timeout, over and over, until the kernel gave up (~16 min). Destroying the
 * socket marks the client unqueryable, so `pg-pool` removes it on release and
 * the next acquire dials the new primary.
 *
 * It is handed to the pool as `PoolConfig.Client`, which `pg-pool` uses for
 * every connection it opens (`@prisma/adapter-pg` passes the config through).
 */
export class DeadPeerAwareClient extends pg.Client {
  constructor(config?: string | pg.ClientConfig) {
    super(config);
    const original = super.query.bind(this) as (...args: unknown[]) => unknown;
    const onSettled = (error: unknown): void => {
      if (error instanceof Error && error.message === QUERY_READ_TIMEOUT_MESSAGE) {
        (this as unknown as { connection?: { stream?: { destroy?: () => void } } }).connection?.stream?.destroy?.();
      }
    };
    // An own property shadows the prototype method for every caller (pg-pool,
    // the adapter), without re-declaring `query`'s dozen overloads.
    (this as unknown as { query: (...args: unknown[]) => unknown }).query = (...args: unknown[]) => {
      const last = args[args.length - 1];
      if (typeof last === 'function') {
        args[args.length - 1] = (error: unknown, result: unknown) => {
          onSettled(error);
          (last as (e: unknown, r: unknown) => void)(error, result);
        };
        return original(...args);
      }
      const out = original(...args);
      if (out && typeof (out as Promise<unknown>).then === 'function') {
        return (out as Promise<unknown>).catch((error: unknown) => {
          onSettled(error);
          throw error;
        });
      }
      // A submittable (e.g. a COPY stream) reports through its own events; not used on these pools.
      return out;
    };
  }
}

/** The dead-peer options every pool merges into its config. */
export interface PgPoolResilienceOptions {
  keepAlive: true;
  keepAliveInitialDelayMillis: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
  query_timeout: number;
  Client: typeof DeadPeerAwareClient;
}

/**
 * The options to spread into a `PoolConfig` (or `PrismaPg` config). Throws on
 * an invalid `PRISMA_PG_QUERY_TIMEOUT_MS`.
 */
export function resolvePgPoolResilienceOptions(env: NodeJS.ProcessEnv = process.env): PgPoolResilienceOptions {
  return {
    keepAlive: true,
    keepAliveInitialDelayMillis: PG_KEEPALIVE_INITIAL_DELAY_MS,
    connectionTimeoutMillis: PG_CONNECTION_TIMEOUT_MS,
    idleTimeoutMillis: PG_IDLE_TIMEOUT_MS,
    query_timeout: resolvePgQueryTimeoutMs(env),
    Client: DeadPeerAwareClient,
  };
}
