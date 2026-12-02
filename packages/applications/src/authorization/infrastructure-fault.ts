import { HttpStatus, ServiceUnavailableException } from '@nestjs/common';

/**
 * TASK-1184 W11b (F-E14-2) — "the credential could not be CHECKED" versus "the credential is bad".
 *
 * Lab E-14: after a Postgres node loss the gateway's DB pool hung for ~17 min, and every API-key
 * request in that window got `401 Invalid API key`. Clients and SDKs treat 401 as a credential
 * error and never retry, so a platform outage read as a revoked key. A lookup that FAILED is a
 * retryable 503 + `Retry-After`; only a lookup that ANSWERED "no such / revoked / expired key"
 * is a 401.
 *
 * The 503 body is the gateway's downstream-unavailable shape (`apps/api/src/filters/downstream-error.ts`
 * `buildDownstreamErrorBody`). This package cannot import the gateway, so the code and the
 * `Retry-After` seconds are mirrored here and held equal to the gateway's by a parity test
 * (`apps/api/src/filters/__tests__/auth-unavailable-parity.task1184.test.ts`).
 */
export const DOWNSTREAM_UNAVAILABLE_CODE = 'GATEWAY.DOWNSTREAM_UNAVAILABLE';

/** Mirrors the gateway's `DOWNSTREAM_RETRY_AFTER_SECONDS`. */
export const AUTH_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

/**
 * Prisma codes for a database the client could not reach or lost (adapter-pg maps ECONNREFUSED /
 * ENOTFOUND → P1001, ETIMEDOUT → P1008, ECONNRESET → P1017, and drops the errno on the way).
 * P1002 / P2024 are the classic engine's "server timed out" / "pool timeout"; P2037 is "too many
 * database connections". A genuine query error (constraint, syntax) carries a P2xxx code that is
 * NOT here and stays whatever it was.
 */
const PRISMA_UNAVAILABLE_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2037']);

/** Socket-level errnos: the peer (Postgres, Redis) could not be reached or dropped the link. */
const TRANSPORT_ERRNOS = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'ENETDOWN',
  'EPIPE',
  'ECONNABORTED',
]);

/**
 * Error NAMES that mean "the store is down": the cache wrapper's own outage error (TASK-1184 W8)
 * and ioredis' retry-exhaustion error. Prisma's initialization error is a client that never
 * reached the database at all.
 */
const UNAVAILABLE_ERROR_NAMES = new Set(['CacheStoreUnavailableError', 'MaxRetriesPerRequestError', 'PrismaClientInitializationError']);

/**
 * Whole-message matches for faults raised as bare `Error`s with no code: pg-pool / pg (the E-14
 * and E-2b symptom, surfaced raw through adapter-pg) and ioredis. Anchored, so a genuine SQL or
 * Redis reply error (`relation … does not exist`, `WRONGTYPE`) is never mistaken for an outage —
 * the same patterns the gateway's `classifyDownstreamFailure` uses. `Query read timeout` is pg's
 * client-side `query_timeout`: the database did not answer a sent query in time (TASK-1184 W12, F-E14-9).
 */
const UNAVAILABLE_MESSAGE_PATTERN =
  /^(timeout exceeded when trying to connect|Connection terminated due to connection timeout|Connection terminated unexpectedly|Query read timeout|Command timed out|Connection is closed\.?|OOM command not allowed.*|LOADING .*|MASTERDOWN .*|CLUSTERDOWN .*|TRYAGAIN .*)$/;

type ErrorLike = { name?: unknown; code?: unknown; errno?: unknown; message?: unknown; cause?: unknown; errors?: unknown };

/**
 * True when `error` — or anything in its `cause` chain / `AggregateError` members — says a data
 * dependency (Postgres, Redis) could not be reached in time. `false` means "not recognised", NOT
 * "a bad credential": the caller keeps its own mapping for everything this does not claim.
 */
export function isInfrastructureFault(error: unknown, depth = 0): boolean {
  if (depth > 5 || typeof error !== 'object' || error === null) return false;
  const e = error as ErrorLike;

  if (typeof e.name === 'string' && UNAVAILABLE_ERROR_NAMES.has(e.name)) return true;
  if (typeof e.code === 'string' && (PRISMA_UNAVAILABLE_CODES.has(e.code) || TRANSPORT_ERRNOS.has(e.code))) return true;
  if (typeof e.errno === 'string' && TRANSPORT_ERRNOS.has(e.errno)) return true;
  if (typeof e.message === 'string' && UNAVAILABLE_MESSAGE_PATTERN.test(e.message)) return true;

  if (Array.isArray(e.errors) && e.errors.some((member) => isInfrastructureFault(member, depth + 1))) return true;
  return e.cause !== undefined && isInfrastructureFault(e.cause, depth + 1);
}

/**
 * The client-facing answer to an authentication step that could not be completed: the gateway's
 * downstream-unavailable body naming the capability ("Authentication") and nothing else — no host,
 * port, driver message or key prefix. The cause belongs on the failure-log line, not here.
 */
export function authenticationUnavailableException(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    statusCode: HttpStatus.SERVICE_UNAVAILABLE,
    error: 'Service Unavailable',
    message: 'Authentication is temporarily unavailable. Please retry.',
    code: DOWNSTREAM_UNAVAILABLE_CODE,
  });
}
