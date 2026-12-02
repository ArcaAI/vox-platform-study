/**
 * TASK-1188 C-4 — the spend-cap routes.
 *
 * Admin plane `admin/tenants/:tenantId/spend-caps`: platform-governed (writes `manage:ProviderSpendCap`,
 * which only the platform policy grants, PLUS the service's imperative platform-admin gate), API keys
 * forbidden, the entitlement svc scope, If-Match required on PATCH (header over body).
 * Tenant plane `tenants/me/spend-caps`: read-only, the caller's own tenant, `read:Tenant`.
 *
 * Delegation and decorator drift only; the authorization pipeline itself is covered by the generated
 * route matrix (e2e) once the manifest is regenerated.
 */
import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { API_KEY_FORBIDDEN, API_KEY_REQUIRED_SCOPES, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators/requiresIfMatch.decorator';
import { ProviderSpendCapAdminController } from '../provider-spend-cap-admin.controller';
import { MySpendCapsController } from '../my-spend-caps.controller';

const T1 = '11111111-1111-1111-1111-111111111111';

function service() {
  return {
    listForTenant: vi.fn(async () => []),
    getForTenant: vi.fn(async () => ({ id: 'cap-1' })),
    create: vi.fn(async () => ({ id: 'cap-1' })),
    update: vi.fn(async () => ({ id: 'cap-1' })),
    remove: vi.fn(async () => undefined),
    listMine: vi.fn(async () => []),
  };
}

describe('TASK-1188 C-4 ProviderSpendCapAdminController — delegation', () => {
  let caps: ReturnType<typeof service>;
  let controller: ProviderSpendCapAdminController;
  beforeEach(() => {
    caps = service();
    controller = new ProviderSpendCapAdminController(caps as never);
  });

  it('list / get / create / delete pass the tenant and cap through', async () => {
    await controller.list(T1);
    expect(caps.listForTenant).toHaveBeenCalledWith(T1);
    await controller.get(T1, 'cap-1');
    expect(caps.getForTenant).toHaveBeenCalledWith(T1, 'cap-1');
    const body = { service: 'llm', provider: 'azure', monthlyCapMicros: 1000 };
    await controller.create(T1, body as never);
    expect(caps.create).toHaveBeenCalledWith(T1, body);
    await controller.remove(T1, 'cap-1');
    expect(caps.remove).toHaveBeenCalledWith(T1, 'cap-1');
  });

  it('PATCH: the If-Match version overrides the body field', async () => {
    await controller.update(T1, 'cap-1', { monthlyCapMicros: 5, expectedVersion: 1 } as never, 7);
    expect(caps.update).toHaveBeenCalledWith(T1, 'cap-1', { monthlyCapMicros: 5, expectedVersion: 7 });
    await controller.update(T1, 'cap-1', { monthlyCapMicros: 5, expectedVersion: 3 } as never, undefined);
    expect(caps.update).toHaveBeenLastCalledWith(T1, 'cap-1', { monthlyCapMicros: 5, expectedVersion: 3 });
  });
});

describe('TASK-1188 C-4 ProviderSpendCapAdminController — decorator drift', () => {
  const reflector = new Reflector();
  const proto = ProviderSpendCapAdminController.prototype;
  const perms = (handler: (...args: never[]) => unknown) =>
    reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [handler, ProviderSpendCapAdminController]) as Array<{ action: string; subject: string }>;

  it('reads need read:ProviderSpendCap; writes need manage:ProviderSpendCap', () => {
    expect(perms(proto.list)).toEqual([{ action: 'read', subject: 'ProviderSpendCap' }]);
    expect(perms(proto.get)).toEqual([{ action: 'read', subject: 'ProviderSpendCap' }]);
    for (const write of [proto.create, proto.update, proto.remove]) expect(perms(write)).toEqual([{ action: 'manage', subject: 'ProviderSpendCap' }]);
  });

  it('forbids API keys and requires the entitlement svc scope at the class level', () => {
    expect(reflector.get(API_KEY_FORBIDDEN, ProviderSpendCapAdminController)).toBeTruthy();
    expect(reflector.get(SERVICE_ACCOUNT_REQUIRED_SCOPES, ProviderSpendCapAdminController)).toEqual(['svc:admin:entitlement:manage']);
  });

  it('PATCH requires If-Match', () => {
    expect(reflector.get(REQUIRES_IF_MATCH_KEY, proto.update)).toBe(true);
  });
});

describe('TASK-1188 C-4 MySpendCapsController', () => {
  it("lists the caller's own caps (no tenant parameter exists)", async () => {
    const caps = service();
    await new MySpendCapsController(caps as never).list();
    expect(caps.listMine).toHaveBeenCalledWith();
  });

  it('read:Tenant, the account-read API-key scope', () => {
    const reflector = new Reflector();
    const proto = MySpendCapsController.prototype;
    expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [proto.list, MySpendCapsController])).toEqual([{ action: 'read', subject: 'Tenant' }]);
    expect(reflector.getAllAndOverride(API_KEY_REQUIRED_SCOPES, [proto.list, MySpendCapsController])).toEqual(['tenant:account:read']);
  });
});
