/**
 * A gateway process holds SEVERAL `pg.Pool`s, not one. If two of them
 * registered under the same role the pool gauges would read the SUM and an
 * operator would believe one pool was twice as busy as it is; if a pool
 * registered under no role at all, its connections would be invisible while
 * still counting against Postgres' `max_connections`.
 *
 * This pins which role each client factory claims. It mocks the adapter seam
 * rather than connecting, so it needs no database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createObservedPgAdapter = vi.fn(() => ({ tag: 'observed-adapter' }));

vi.mock('../pool-observability.js', () => ({
  createObservedPgAdapter,
}));

vi.mock('../generated/core-prisma-client/client.js', () => ({
  PrismaClient: class MockPrismaClient {
    $extends = vi.fn().mockReturnThis();
    // TASK-1180 L-1: the client subscribes to its warn/error log events.
    $on = vi.fn();
  },
  Prisma: {
    PrismaClientKnownRequestError: class extends Error {},
    PrismaClientUnknownRequestError: class extends Error {},
    PrismaClientRustPanicError: class extends Error {},
    PrismaClientInitializationError: class extends Error {},
    PrismaClientValidationError: class extends Error {},
  },
}));

vi.mock('../env.js', () => ({}));

const originalEnv = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  createObservedPgAdapter.mockClear();
  process.env = { ...originalEnv, DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/db', PRISMA_PG_MAX: '9' };
});

afterEach(() => {
  process.env = originalEnv;
});

/** The role argument of every adapter this module built, in order. */
async function rolesClaimedBy(use: (m: typeof import('../client.js')) => unknown): Promise<string[]> {
  const module = await import('../client.js');
  use(module);
  return createObservedPgAdapter.mock.calls.map((call) => (call as unknown as [string])[0]);
}

describe('pool roles claimed by the client factories', () => {
  it('labels the tenant-scoped singleton `extended`', async () => {
    expect(await rolesClaimedBy((m) => m.getExtendedPrismaClient())).toEqual(['extended']);
  });

  it('labels the unscoped platform-admin singleton `platform-admin`', async () => {
    expect(await rolesClaimedBy((m) => m.getPlatformAdminPrismaClient_Unscoped())).toEqual(['platform-admin']);
  });

  it('gives the two singletons DISTINCT roles in one process', async () => {
    const module = await import('../client.js');
    module.getExtendedPrismaClient();
    module.getPlatformAdminPrismaClient_Unscoped();
    expect(createObservedPgAdapter.mock.calls.map((c) => (c as unknown as [string])[0]).sort()).toEqual(['extended', 'platform-admin']);
  });

  it('labels throwaway test/script clients `adhoc` so they cannot pollute the gateway roles', async () => {
    expect(await rolesClaimedBy((m) => m.createNewPrismaClient())).toEqual(['adhoc']);
    createObservedPgAdapter.mockClear();
    expect(await rolesClaimedBy((m) => m.createNewExtendedPrismaClient())).toEqual(['adhoc']);
  });

  it('still hands the adapter the pool size PRISMA_PG_MAX asked for', async () => {
    const module = await import('../client.js');
    module.getExtendedPrismaClient();
    expect(createObservedPgAdapter).toHaveBeenCalledWith('extended', expect.objectContaining({ max: 9, connectionTimeoutMillis: 5_000 }));
  });

  // TASK-1184 W11a (F-E14-1): every pool drops dead sockets — keepalive, idle/connect bounds and a
  // client-side query timeout — on BOTH singletons, and the query timeout honours its env override.
  it('hands every pool the dead-peer options (keepalive, idle, connect and client-side query timeouts)', async () => {
    process.env.PRISMA_PG_QUERY_TIMEOUT_MS = '45000';
    const module = await import('../client.js');
    const { DeadPeerAwareClient } = await import('../pool-resilience.js');
    module.getExtendedPrismaClient();
    module.getPlatformAdminPrismaClient_Unscoped();
    for (const call of createObservedPgAdapter.mock.calls as unknown as Array<[string, Record<string, unknown>]>) {
      expect(call[1]).toMatchObject({
        keepAlive: true,
        keepAliveInitialDelayMillis: 10_000,
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 30_000,
        query_timeout: 45_000,
        Client: DeadPeerAwareClient,
      });
    }
    expect(createObservedPgAdapter).toHaveBeenCalledTimes(2);
  });

  it('refuses an invalid PRISMA_PG_QUERY_TIMEOUT_MS instead of building an unbounded pool', async () => {
    process.env.PRISMA_PG_QUERY_TIMEOUT_MS = 'forever';
    const module = await import('../client.js');
    expect(() => module.getExtendedPrismaClient()).toThrow(/PRISMA_PG_QUERY_TIMEOUT_MS/);
  });
});
