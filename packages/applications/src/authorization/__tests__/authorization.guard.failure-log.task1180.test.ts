/**
 * TASK-1180 TS-7 / TS-8 — AuthorizationGuard attaches its reason to the
 * exception it throws and writes no line of its own: the gateway's terminal
 * filter writes ONE failure line per failed request. The line names the
 * route TEMPLATE, never `request.url` (query string, raw ids).
 */
import { ExecutionContext, ForbiddenException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthorizationGuard, PERMISSION_MODE_KEY, REQUIRED_PERMISSIONS_KEY, SKIP_AUTH_KEY } from '../authorization.guard';
import type { AppAbility, PolicyEngine } from '../policy.engine';

const FAILURE_LOG_CONTEXT = Symbol.for('hope.failureLogContext');
const contextOf = (err: unknown) => (err as Record<symbol, Record<string, unknown>>)[FAILURE_LOG_CONTEXT];

function ctx(url: string, routePath: string): ExecutionContext {
  const request = { url, method: 'GET', route: { path: routePath }, params: {} };
  return { getHandler: vi.fn(), getClass: vi.fn(), switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
}

function reflectorFor(required: unknown) {
  return {
    getAllAndOverride: vi.fn((key: string) => {
      if (key === SKIP_AUTH_KEY) return false;
      if (key === REQUIRED_PERMISSIONS_KEY) return required;
      if (key === PERMISSION_MODE_KEY) return 'AND';
      return undefined;
    }),
  } as unknown as Reflector;
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('AuthorizationGuard failure context (TASK-1180)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it('an admin route with no decorator: attaches the reason and the template, logs nothing', async () => {
    const guard = new AuthorizationGuard(reflectorFor([]), {} as PolicyEngine, { get: vi.fn(), set: vi.fn() } as never);

    const err = await rejection(guard.canActivate(ctx('/api/v1/admin/users?email=x@y.z', '/api/v1/admin/users')));

    expect(err).toBeInstanceOf(ForbiddenException);
    expect(contextOf(err)).toMatchObject({ reason: 'admin_route_without_permission_decorator', route: '/api/v1/admin/users' });
    expect(JSON.stringify(contextOf(err))).not.toContain('x@y.z');
    expect(warn).not.toHaveBeenCalled();
  });

  it('no user in context', async () => {
    const guard = new AuthorizationGuard(
      reflectorFor([{ action: 'read', subject: 'User' }]),
      {} as PolicyEngine,
      { get: vi.fn(), set: vi.fn() } as never,
    );

    const err = await rejection(guard.canActivate(ctx('/api/v1/users/1', '/api/v1/users/:id')));

    expect(contextOf(err)).toMatchObject({ reason: 'no_user_in_context', route: '/api/v1/users/:id' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('a failed ability build keeps the original error and the error level', async () => {
    const boom = new Error('db down');
    const engine = { buildAbility: vi.fn().mockRejectedValue(boom) } as unknown as PolicyEngine;
    const guard = new AuthorizationGuard(reflectorFor([{ action: 'read', subject: 'User' }]), engine, {
      get: vi.fn(() => ({ id: 'u1', tenantId: 't1' })),
      set: vi.fn(),
    } as never);

    const err = await rejection(guard.canActivate(ctx('/api/v1/users/1', '/api/v1/users/:id')));

    expect(contextOf(err)).toMatchObject({ reason: 'ability_build_failed', level: 'error', error: boom });
    expect(error).not.toHaveBeenCalled();
  });

  it('a denied permission names what was missing', async () => {
    const ability = { can: vi.fn(() => false) } as unknown as AppAbility;
    const engine = { buildAbility: vi.fn().mockResolvedValue(ability) } as unknown as PolicyEngine;
    const guard = new AuthorizationGuard(reflectorFor([{ action: 'read', subject: 'User' }]), engine, {
      get: vi.fn(() => ({ id: 'u1', tenantId: 't1' })),
      set: vi.fn(),
    } as never);

    const err = await rejection(guard.canActivate(ctx('/api/v1/users/1', '/api/v1/users/:id')));

    expect(contextOf(err)).toMatchObject({ reason: 'permission_denied', deniedPermissions: ['read:User'], route: '/api/v1/users/:id' });
    expect(warn).not.toHaveBeenCalled();
  });
});
