/**
 * TASK-1184 W11b F-E14-2 — an API-key lookup that fails for an INFRASTRUCTURE reason is a retryable
 * 503 + `Retry-After` in the gateway's downstream-unavailable shape, never `401 Invalid API key`.
 *
 * Lab E-14 (Postgres VM stop): the gateway's DB pool hung on dead sockets for ~17 min and every one
 * of 160 API-key session creates got 401 "Invalid API key". Clients and SDKs read 401 as a bad
 * credential and do not retry, so a platform outage looked like a revoked key.
 */
import { ExecutionContext, HttpException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CacheStoreUnavailableError } from '../../services/baseServices/redis/redis-cache.service';
import { PolicyEngine } from '../policy.engine';
import { API_KEY_REQUIRED_SCOPES, UnifiedAuthGuard } from '../unified-auth.guard';
import { AUTH_UNAVAILABLE_RETRY_AFTER_SECONDS, DOWNSTREAM_UNAVAILABLE_CODE } from '../infrastructure-fault';

const KEY_ENTITY = { id: 'key-1', keyName: 'k', tenantId: 'tenant-1', userId: 'user-1', scopes: ['read:data'], rateLimit: 100, allowedIps: [] };

function contextWith(response: Record<string, unknown> | undefined) {
  const request = { headers: {}, method: 'POST', url: '/api/v1/stt/stream/sessions', ip: '127.0.0.1', params: {} };
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}

function fakeResponse() {
  const headers = new Map<string, string>();
  return {
    headers,
    headersSent: false,
    setHeader: vi.fn((name: string, value: string) => headers.set(name, value)),
    getHeader: vi.fn((name: string) => headers.get(name)),
  };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('UnifiedAuthGuard — API-key lookup fault → 503 + Retry-After (F-E14-2)', () => {
  let apiKeyService: { extractApiKeyFromRequest: ReturnType<typeof vi.fn>; authenticateByRawKey: ReturnType<typeof vi.fn>; hasScope: ReturnType<typeof vi.fn> };
  let rateLimiter: { checkRateLimit: ReturnType<typeof vi.fn> };
  let guard: UnifiedAuthGuard;

  beforeEach(() => {
    const reflector = { getAllAndOverride: vi.fn((key: string) => (key === API_KEY_REQUIRED_SCOPES ? ['read:data'] : undefined)) } as unknown as Reflector;
    apiKeyService = {
      extractApiKeyFromRequest: vi.fn().mockReturnValue('hope_sk_live_abcdef123456'),
      authenticateByRawKey: vi.fn(),
      hasScope: vi.fn().mockReturnValue(true),
    };
    rateLimiter = { checkRateLimit: vi.fn().mockResolvedValue({ allowed: true, remaining: 1, limit: 100, resetAt: new Date() }) };
    const cls = { get: vi.fn().mockReturnValue(undefined), set: vi.fn() };
    guard = new UnifiedAuthGuard(reflector, apiKeyService as never, { buildAbility: vi.fn() } as unknown as PolicyEngine, cls as never, rateLimiter as never, {
      canActivate: vi.fn().mockResolvedValue(true),
    } as never);
  });

  const infrastructureFaults: Array<[string, () => unknown]> = [
    // E-14 / E-2b: pg-pool's connect timeout, raised raw through adapter-pg.
    ['the pg-pool connect timeout', () => new Error('timeout exceeded when trying to connect')],
    ['a pool timeout under a driver-adapter wrapper (cause chain)', () => new Error('query failed', { cause: new Error('timeout exceeded when trying to connect') })],
    // adapter-pg maps ECONNREFUSED / ETIMEDOUT / ECONNRESET to these Prisma codes, with no errno left on the error.
    ['Prisma P1001 (database not reachable)', () => Object.assign(new Error("Can't reach database server at `db:5432`"), { name: 'PrismaClientKnownRequestError', code: 'P1001' })],
    ['Prisma P1008 (socket timeout)', () => Object.assign(new Error('Operation has timed out'), { name: 'PrismaClientKnownRequestError', code: 'P1008' })],
    ['Prisma P1017 (server closed the connection)', () => Object.assign(new Error('Server has closed the connection.'), { name: 'PrismaClientKnownRequestError', code: 'P1017' })],
    ['a socket errno', () => Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' })],
  ];

  it.each(infrastructureFaults)('%s during the key lookup is 503 with the downstream-unavailable body and Retry-After', async (_label, make) => {
    apiKeyService.authenticateByRawKey.mockRejectedValue(make());
    const response = fakeResponse();

    const error = await rejectionOf(guard.canActivate(contextWith(response)));

    expect(error).toBeInstanceOf(HttpException);
    expect(error).not.toBeInstanceOf(UnauthorizedException);
    expect((error as HttpException).getStatus()).toBe(503);
    expect((error as HttpException).getResponse()).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Authentication is temporarily unavailable. Please retry.',
      code: DOWNSTREAM_UNAVAILABLE_CODE,
    });
    expect(DOWNSTREAM_UNAVAILABLE_CODE).toBe('GATEWAY.DOWNSTREAM_UNAVAILABLE');
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', String(AUTH_UNAVAILABLE_RETRY_AFTER_SECONDS));
  });

  it('a Redis outage in the per-key rate limiter is the same 503, not a 401', async () => {
    apiKeyService.authenticateByRawKey.mockResolvedValue(KEY_ENTITY);
    rateLimiter.checkRateLimit.mockRejectedValue(new CacheStoreUnavailableError('command_timeout'));
    const response = fakeResponse();

    const error = await rejectionOf(guard.canActivate(contextWith(response)));

    expect((error as HttpException).getStatus()).toBe(503);
    expect(response.headers.get('Retry-After')).toBe(String(AUTH_UNAVAILABLE_RETRY_AFTER_SECONDS));
  });

  it('never leaks the cause (host, port, driver message) into the client body', async () => {
    apiKeyService.authenticateByRawKey.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' }));

    const error = await rejectionOf(guard.canActivate(contextWith(fakeResponse())));

    const body = JSON.stringify((error as HttpException).getResponse());
    expect(body).not.toMatch(/10\.0\.0\.5|5432|ECONNREFUSED|hope_sk/);
  });

  it('keeps an existing Retry-After and tolerates a context with no response object', async () => {
    apiKeyService.authenticateByRawKey.mockRejectedValue(new Error('timeout exceeded when trying to connect'));
    const response = fakeResponse();
    response.headers.set('Retry-After', '30');

    expect(((await rejectionOf(guard.canActivate(contextWith(response)))) as HttpException).getStatus()).toBe(503);
    expect(response.setHeader).not.toHaveBeenCalled();
    expect(((await rejectionOf(guard.canActivate(contextWith(undefined)))) as HttpException).getStatus()).toBe(503);
  });

  it('a key that is really absent stays 401 "Invalid API key", with no Retry-After', async () => {
    apiKeyService.authenticateByRawKey.mockRejectedValue(new UnauthorizedException('Invalid API key'));
    const response = fakeResponse();

    const error = await rejectionOf(guard.canActivate(contextWith(response)));

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as HttpException).message).toBe('Invalid API key');
    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it.each(['API key has been revoked', 'API key has expired'])('a %s key stays 401', async (reason) => {
    apiKeyService.authenticateByRawKey.mockRejectedValue(new UnauthorizedException(reason));

    const error = await rejectionOf(guard.canActivate(contextWith(fakeResponse())));

    expect((error as HttpException).getStatus()).toBe(401);
  });

  it('an unclassified non-HTTP error keeps the existing 401 (only a recognised outage becomes 503)', async () => {
    apiKeyService.authenticateByRawKey.mockRejectedValue(new Error('TenantScope: tenant context required for model ApiKey'));

    const error = await rejectionOf(guard.canActivate(contextWith(fakeResponse())));

    expect((error as HttpException).getStatus()).toBe(401);
  });
});
