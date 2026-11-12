/**
 * TASK-1180 L-1 — the Prisma client never echoes queries, in any environment,
 * and its own `warn` / `error` events are handed to the registered log sink
 * (`Symbol.for('hope.prismaLogSink')`, installed by the gateway's
 * `LoggingService`) instead of being printed as `prisma:` plain text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const constructed: Array<{ options: Record<string, unknown>; handlers: Map<string, (e: unknown) => void> }> = [];

vi.mock('@prisma/adapter-pg', () => ({ PrismaPg: vi.fn() }));

vi.mock('../generated/core-prisma-client/client.js', () => ({
  PrismaClient: class MockPrismaClient {
    handlers = new Map<string, (e: unknown) => void>();
    constructor(options: Record<string, unknown>) {
      constructed.push({ options, handlers: this.handlers });
    }
    $on(event: string, handler: (e: unknown) => void) {
      this.handlers.set(event, handler);
    }
    $connect = vi.fn().mockResolvedValue(undefined);
    $disconnect = vi.fn().mockResolvedValue(undefined);
    $extends = vi.fn().mockReturnThis();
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

const SINK = Symbol.for('hope.prismaLogSink');
const originalEnv = { ...process.env };

beforeEach(() => {
  constructed.length = 0;
  vi.resetModules();
  process.env = { ...originalEnv, DATABASE_URL: 'postgresql://user:pw@localhost:5432/db' };
});

afterEach(() => {
  process.env = originalEnv;
  delete (globalThis as Record<symbol, unknown>)[SINK];
});

describe('Prisma client logging (TASK-1180 L-1)', () => {
  it.each(['development', 'test', 'production'])('in %s, logs warn and error as events and never queries', async (nodeEnv) => {
    process.env.NODE_ENV = nodeEnv;
    const { createNewPrismaClient } = await import('../client');
    createNewPrismaClient();

    const log = constructed[0].options.log as Array<{ emit: string; level: string }>;
    expect(log).toEqual([
      { emit: 'event', level: 'warn' },
      { emit: 'event', level: 'error' },
    ]);
    expect(log.some((l) => l.level === 'query' || l.level === 'info')).toBe(false);
  });

  it('forwards warn and error events to the registered sink', async () => {
    const sink = vi.fn();
    (globalThis as Record<symbol, unknown>)[SINK] = sink;
    const { createNewPrismaClient } = await import('../client');
    createNewPrismaClient();

    const { handlers } = constructed[0];
    handlers.get('warn')?.({ message: 'pool nearly exhausted', target: 'pg' });
    handlers.get('error')?.({ message: 'Invalid `prisma.user.findMany()` invocation:\nArgument where …', target: 'x' });

    expect(sink).toHaveBeenCalledWith('warn', { message: 'pool nearly exhausted', target: 'pg' });
    expect(sink).toHaveBeenCalledWith('error', expect.objectContaining({ target: 'x' }));
  });

  it('a sink that throws never reaches the query path', async () => {
    (globalThis as Record<symbol, unknown>)[SINK] = () => {
      throw new Error('sink broke');
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const { createNewPrismaClient } = await import('../client');
    createNewPrismaClient();
    expect(() => constructed[0].handlers.get('error')?.({ message: 'x' })).not.toThrow();
    vi.restoreAllMocks();
  });
});
