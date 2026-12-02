/**
 * TASK-1184 W8 E6 — the lab case (E-18 §17 test ii) against a REAL Redis: the cache client's
 * connection drops while a stream session is live. The ownership check must answer a retryable 503
 * while the store cannot be read, and pass again once it reconnects — the binding was never lost.
 * Before E6 the drop read as "no binding" and the live session's refresh-ticket answered 404.
 *
 * The outage is made by `CLIENT KILL ID` on THIS test's own cache connection only, so a sibling
 * suite sharing the test Redis is untouched.
 *
 * INTEGRATION: needs the test Redis (port 6380, `.env.test`). Writes only keys under a random id.
 */
import 'reflect-metadata';
import { Logger, ServiceUnavailableException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { of, firstValueFrom } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RedisCacheService, standaloneRedisSpec } from '@arcaai/applications';
import { StreamSessionTenantBindingService } from '../../stream-session-tenant-binding.service';
import { TenantOwnedResourceInterceptor } from '../../tenant-owned-resource.interceptor';

const HOST = process.env.REDIS_HOST ?? 'localhost';
const PORT = Number(process.env.REDIS_PORT ?? 6380);
const PASSWORD = process.env.REDIS_PASS || undefined;
const spec = () => standaloneRedisSpec({ host: HOST, port: PORT, password: PASSWORD });

const SID = `w8e6-${randomUUID()}`;
const TENANT = 'tenant-e6';
const OWNER = 'user-e6';

let cache: RedisCacheService;
let admin: Redis;
let binding: StreamSessionTenantBindingService;

const internalClient = () => (cache as unknown as { redis: Redis }).redis;

function interceptorFor() {
  const reflector = { getAllAndOverride: () => ({ modelName: 'StreamSession', paramName: 'sessionId', lookup: 'session' }) } as unknown as Reflector;
  const cls = { get: (key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: OWNER } : undefined) };
  const interceptor = new TenantOwnedResourceInterceptor(
    reflector,
    cls as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    binding,
  );
  const headers = new Map<string, string>();
  const ctx = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({ params: { sessionId: SID } }),
      getResponse: () => ({ setHeader: (k: string, v: string) => headers.set(k, v), getHeader: (k: string) => headers.get(k) }),
    }),
  } as unknown as ExecutionContext;
  const next: CallHandler = { handle: () => of('handled') };
  return { run: async () => firstValueFrom(await interceptor.intercept(ctx, next)), headers };
}

describe('TASK-1184 W8 E6 — stream-session ownership across a real Redis connection drop', () => {
  beforeAll(async () => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
    cache = new RedisCacheService({ isRedisConfigured: () => true, getRedisConnectionSpec: spec } as never);
    await cache.onModuleInit();
    expect(cache.isConnected()).toBe(true);
    admin = new Redis({ host: HOST, port: PORT, password: PASSWORD, maxRetriesPerRequest: 1 });
    binding = new StreamSessionTenantBindingService(cache);
    await binding.bind(SID, TENANT, OWNER, 120);
  });

  afterAll(async () => {
    await admin?.del(`stream-session-tenant:${SID}`);
    await admin?.quit();
    await cache?.onApplicationShutdown();
    vi.restoreAllMocks();
  });

  it('store up: owned session passes; an unknown session is a plain miss (null)', async () => {
    await expect(interceptorFor().run()).resolves.toBe('handled');
    await expect(binding.lookupBinding(`${SID}-absent`)).resolves.toBeNull();
  });

  it('connection dropped: 503 + Retry-After (never 404); reconnected: the same session passes again', async () => {
    const clientId = await internalClient().client('ID');
    const closed = new Promise<void>((resolve) => internalClient().once('close', () => resolve()));
    await admin.client('KILL', 'ID', String(clientId));
    await closed;

    // Same tick as the close: the cache knows it is disconnected and the reconnect has not landed.
    const during = interceptorFor();
    const error = await during.run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(during.headers.get('Retry-After')).toBeDefined();

    const deadline = Date.now() + 10_000;
    while (!cache.isConnected()) {
      if (Date.now() > deadline) throw new Error('cache did not reconnect');
      await new Promise((r) => setTimeout(r, 25));
    }
    await expect(interceptorFor().run()).resolves.toBe('handled');
  });
});
