/** BUG-103 (OD-1) — an impersonation is renewed by its operator, under the rules that started it. */
import { ForbiddenException } from '@nestjs/common';
import { SysEventType } from '@arcaai/domains';
import * as jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthController, USER_IMPERSONATION_RENEWED } from '../auth.controller';

const SECRET = 'test-secret-key';
const REQ = { ip: '127.0.0.1', headers: {} } as never;
const now = () => Math.floor(Date.now() / 1000);

function actAs(claims: Record<string, unknown> = {}, ageSeconds = 3600, secret = SECRET): string {
  const iat = now() - ageSeconds;
  return jwt.sign({ id: 'doctor', tenantId: 't-1', impersonatedBy: 'admin', jti: 'impersonate-abc', iat, exp: iat + 1800, ...claims }, secret);
}

function build(
  opts: {
    actor?: Record<string, unknown>;
    roles?: Record<string, string[]>;
    revoked?: boolean;
    target?: unknown;
    tenants?: string[];
    maxMinutes?: number;
  } = {},
) {
  const roles: Record<string, string[]> = { admin: ['SUPER_ADMIN'], doctor: ['DOCTOR'], ...opts.roles };
  const actor = opts.actor ?? { id: 'admin' };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? actor : null)), set: vi.fn() };
  const eventEmitter = { emit: vi.fn() };
  const settings = { getValueWithDefault: vi.fn((_key: string, fallback: unknown) => opts.maxMinutes ?? fallback) };
  const users = {
    findFirst: vi.fn(async () => (opts.target === undefined ? { id: 'doctor', username: 'doc', UserProfile: { email: 'd@x' } } : opts.target)),
  };
  const assignments = {
    findActiveRolesForUser: vi.fn(async (id: string) => (roles[id] ?? []).map((name) => ({ id: name, name, permissions: [] }))),
    findActiveTenantIdsForUser: vi.fn(async () => opts.tenants ?? ['t-1']),
  };
  const controller = new AuthController(
    {} as never,
    {} as never,
    settings as never,
    assignments as never,
    users as never,
    {} as never,
    {} as never,
    {} as never,
    cls as never,
    {} as never,
    { isRevoked: vi.fn(async () => opts.revoked ?? false) } as never,
    { getSecretSync: () => SECRET, getSecretOptional: async () => undefined } as never,
    {} as never,
    {} as never,
    eventEmitter as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { controller, eventEmitter };
}

const renew = (controller: AuthController, token: string) => controller.renewImpersonation({ impersonationToken: token }, REQ);

describe('POST auth/impersonate/renew', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renews an expired token for the same target and tenant, and audits it', async () => {
    const { controller, eventEmitter } = build();
    const before = actAs();
    const { token } = await renew(controller, before);
    const claims = jwt.verify(token, SECRET) as Record<string, unknown>;
    expect(claims).toMatchObject({ id: 'doctor', tenantId: 't-1', impersonatedBy: 'admin', impersonationStartedAt: now() - 3600 });
    expect(claims.jti).not.toBe('impersonate-abc');
    expect((claims.exp as number) - (claims.iat as number)).toBe(1800);
    const audit = eventEmitter.emit.mock.calls.find(([name]) => name === SysEventType.ResourceViewed)?.[1];
    expect(audit).toMatchObject({ forceAuditLog: true, responsibleEntityId: 'admin', data: { action: USER_IMPERSONATION_RENEWED } });
  });

  it('keeps the original start across renewals and stops at the cap', async () => {
    const { controller } = build({ maxMinutes: 120 });
    await expect(renew(controller, actAs({ impersonationStartedAt: now() - 7201 }, 600))).rejects.toThrow('maximum length');
  });

  it('never outlives the cap', async () => {
    const { controller } = build({ maxMinutes: 61 });
    const claims = jwt.decode((await renew(controller, actAs())).token) as { exp: number; iat: number };
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(61);
  });

  it.each([
    ['another operator', () => build({ actor: { id: 'other' }, roles: { other: ['SUPER_ADMIN'] } }), actAs],
    ['an act-as caller', () => build({ actor: { id: 'doctor', impersonatedBy: 'admin' } }), actAs],
    ['a revoked token', () => build({ revoked: true }), actAs],
    ['a forged token', () => build(), () => actAs({}, 3600, 'wrong-secret')],
    ['an ordinary session token', () => build(), () => actAs({ jti: 'session-1' })],
    ['an operator who lost the role', () => build({ roles: { admin: ['DOCTOR'] } }), actAs],
    ['a tenant admin of another tenant', () => build({ actor: { id: 'admin', tenantId: 't-2' }, roles: { admin: ['TENANT_ADMIN'] } }), actAs],
    ['a disabled target', () => build({ target: null }), actAs],
    ['a target promoted to super admin', () => build({ roles: { doctor: ['SUPER_ADMIN'] } }), actAs],
    ['a target removed from the tenant', () => build({ tenants: ['t-9'] }), actAs],
  ])('refuses %s', async (_name, setup, token) => {
    await expect(renew(setup().controller, token())).rejects.toBeInstanceOf(ForbiddenException);
  });
});
