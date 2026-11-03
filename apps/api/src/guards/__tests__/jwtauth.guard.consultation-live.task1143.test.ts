/**
 * TASK-1143 AC-3 — a ticket for a TENANT stream. The route has no id in its path, so the ticket's
 * scope is checked against the tenant the ticket itself was minted for, and that tenant is what the
 * request then runs as.
 */
import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SKIP_AUTH_KEY } from '@arcaai/applications';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STREAM_SCOPE_METADATA } from '../../modules/auth/decorators/stream-scope.decorator';
import { JwtAuthGuard } from '../jwtauth.guard';

vi.mock('@nestjs/passport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nestjs/passport')>();
  return { ...actual, AuthGuard: () => class {} };
});

const SCOPE_CONFIG = { namespace: 'consultation_live', workingTenant: true };

function run(stored: { tenantId: string | null; scope: string } | null) {
  const reflector = {
    getAllAndOverride: vi.fn((key: unknown) => (key === SKIP_AUTH_KEY ? false : key === STREAM_SCOPE_METADATA ? SCOPE_CONFIG : undefined)),
  } as unknown as Reflector;
  const tickets = { consumeTicket: vi.fn(async () => stored && { userId: 'admin-1', exp: Date.now() + 30_000, impersonatedBy: null, ...stored }) };
  const cls = { set: vi.fn(), get: vi.fn() };
  const guard = new JwtAuthGuard(reflector, tickets as never, cls as never);
  const request = { query: { ticket: 'tkt-1' }, params: {} as Record<string, string>, user: undefined as unknown };
  const context = {
    getHandler: () => 'handler',
    getClass: () => 'class',
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { outcome: guard.canActivate(context), request, cls };
}

describe('a @StreamScope({ workingTenant: true }) route', () => {
  it('accepts a ticket minted for its own tenant and runs the request as that tenant', async () => {
    const { outcome, request, cls } = run({ tenantId: 'tenant-a', scope: 'consultation_live:tenant-a' });
    await expect(outcome).resolves.toBe(true);
    expect(request.user).toEqual({ id: 'admin-1', tenantId: 'tenant-a' });
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-a');
  });

  it('refuses a scope naming another tenant than the ticket`s own', async () => {
    const { outcome } = run({ tenantId: 'tenant-a', scope: 'consultation_live:tenant-b' });
    await expect(outcome).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a ticket with no tenant', async () => {
    const { outcome } = run({ tenantId: null, scope: 'consultation_live:null' });
    await expect(outcome).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a ticket of another namespace naming the same tenant', async () => {
    const { outcome } = run({ tenantId: 'tenant-a', scope: 'user_notifications:tenant-a' });
    await expect(outcome).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
