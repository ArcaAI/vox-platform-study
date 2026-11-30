/** TASK-1184 W11b (F-E14-2) — what the auth path may treat as "could not check" rather than "bad credential". */
import { describe, expect, it } from 'vitest';

import { isInfrastructureFault } from '../infrastructure-fault';

const prisma = (code: string, message = 'x') => Object.assign(new Error(message), { name: 'PrismaClientKnownRequestError', code });

describe('isInfrastructureFault', () => {
  it.each([
    ['pg-pool connect timeout', new Error('timeout exceeded when trying to connect')],
    ['pg connection timeout', new Error('Connection terminated due to connection timeout')],
    ['pg unexpected termination', new Error('Connection terminated unexpectedly')],
    // TASK-1184 W12 (F-E14-9, lab E-14 r3): pg's client-side `query_timeout` firing on a socket to a
    // stopped primary, raised as a bare Error through pg-pool and adapter-pg.
    ['pg query_timeout on a dead primary', new Error('Query read timeout')],
    ['Prisma P1001', prisma('P1001')],
    ['Prisma P1008', prisma('P1008')],
    ['Prisma P1017', prisma('P1017')],
    ['Prisma P2024 pool timeout', prisma('P2024')],
    ['Prisma initialization error', Object.assign(new Error("Can't reach database server"), { name: 'PrismaClientInitializationError' })],
    ['cache wrapper outage', Object.assign(new Error('Cache store unavailable (not_connected)'), { name: 'CacheStoreUnavailableError' })],
    ['ioredis retry exhaustion', Object.assign(new Error('Reached the max retries per request limit'), { name: 'MaxRetriesPerRequestError' })],
    ['ioredis closed link', new Error('Connection is closed.')],
    ['ioredis command timeout', new Error('Command timed out')],
    ['socket errno', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['nested in a cause chain', new Error('wrapper', { cause: new Error('wrapper 2', { cause: prisma('P1001') }) })],
    ['inside an AggregateError', new AggregateError([Object.assign(new Error('a'), { code: 'ECONNREFUSED' })], 'all failed')],
  ])('recognises %s', (_label, error) => {
    expect(isInfrastructureFault(error)).toBe(true);
  });

  it.each([
    ['a unique-constraint violation', prisma('P2002')],
    ['a missing relation', new Error('relation "core.ApiKey" does not exist')],
    ['a Redis reply error', new Error('WRONGTYPE Operation against a key holding the wrong kind of value')],
    ['a bare unstructured message', new Error('DB connection failed')],
    ['a tenant-scope programming error', new Error('TenantScope: tenant context required for model ApiKey')],
    ['a near-miss message', new Error('query timeout exceeded when trying to connect to nothing')],
    ['a near-miss query-timeout message', new Error('Query read timeout in user code')],
    ['a non-object', 'timeout exceeded when trying to connect'],
    ['null', null],
  ])('does not claim %s', (_label, error) => {
    expect(isInfrastructureFault(error)).toBe(false);
  });

  it('stops on a self-referencing cause chain', () => {
    const loop: Error & { cause?: unknown } = new Error('loop');
    loop.cause = loop;
    expect(isInfrastructureFault(loop)).toBe(false);
  });
});
