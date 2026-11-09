/**
 * TASK-1166 (Round 3 follow-ups) — the controller side of the task-defaults routes: the atomic
 * replace, the tier read, the tenant-readable platform projection and the override count. The
 * privilege rules live in the service (tested there); these cover validation, tenant scoping,
 * If-Match precedence, declared permissions and route order.
 */
import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { AiRoutingPolicyAdminController } from '../ai-routing-policy-admin.controller';

type Ctx = { user?: { roles?: string[] | null; tenantId?: string } | null; tenantId?: string };
const SUPER: Ctx['user'] = { roles: ['SUPER_ADMIN'] };
const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TENANT_ADMIN: Ctx['user'] = { roles: ['TENANT_ADMIN'], tenantId: 'tenant-a' };

function makeController(ctx: Ctx) {
  const service = {
    getTaskDefaults: vi.fn().mockResolvedValue({ version: 4 }),
    replaceTaskDefaults: vi.fn().mockResolvedValue({ version: 9 }),
    getPlatformTaskDefaults: vi.fn().mockResolvedValue([]),
    countTenantOverrides: vi.fn().mockResolvedValue([]),
  };
  const cls = { get: vi.fn((key: string) => (ctx as Record<string, unknown>)[key]) };
  return { controller: new AiRoutingPolicyAdminController(service as never, cls as never), service };
}

const proto = AiRoutingPolicyAdminController.prototype as unknown as Record<string, () => unknown>;

describe('GET tasks/:taskKey/defaults', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads one tier for the scoped tenant', async () => {
    const { controller, service } = makeController({ user: SUPER, tenantId: 'working' });
    await controller.getTaskDefaults('text.generation', 'tenant', 'other');
    expect(service.getTaskDefaults).toHaveBeenCalledWith('other', 'text.generation', 'tenant');
  });

  it('400s an unknown task key or tier before reaching the service', async () => {
    const { controller, service } = makeController({ user: SUPER, tenantId: 'working' });
    await expect(controller.getTaskDefaults('not.a.task', 'tenant')).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.getTaskDefaults('text.generation', 'global' as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(service.getTaskDefaults).not.toHaveBeenCalled();
  });

  it("404s a tenant admin naming another tenant's tier", async () => {
    const { controller, service } = makeController({ user: TENANT_ADMIN, tenantId: 'tenant-a' });
    await expect(controller.getTaskDefaults('text.generation', 'tenant', 'tenant-b')).rejects.toBeInstanceOf(NotFoundException);
    expect(service.getTaskDefaults).not.toHaveBeenCalled();
  });

  // F-2 — the platform default lives in SYSTEM, so a platform admin needs no working tenant to read it.
  it('tier=system: a platform admin with NO working tenant reads the SYSTEM tier (no 400)', async () => {
    const { controller, service } = makeController({ user: SUPER });
    await controller.getTaskDefaults('text.generation', 'system');
    expect(service.getTaskDefaults).toHaveBeenCalledWith(SYSTEM, 'text.generation', 'system');
  });

  it('tier=system: a working tenant or ?tenantId= never turns the platform tier into a customer tenant', async () => {
    const { controller, service } = makeController({ user: SUPER, tenantId: 'working' });
    await controller.getTaskDefaults('text.generation', 'system', 'other');
    expect(service.getTaskDefaults).toHaveBeenCalledWith(SYSTEM, 'text.generation', 'system');
  });

  it('tier=system: a tenant admin stays pinned to its own tenant (the service refuses the tier), and another tenant is still 404', async () => {
    const { controller, service } = makeController({ user: TENANT_ADMIN, tenantId: 'tenant-a' });
    await controller.getTaskDefaults('text.generation', 'system');
    expect(service.getTaskDefaults).toHaveBeenCalledWith('tenant-a', 'text.generation', 'system');
    await expect(controller.getTaskDefaults('text.generation', 'system', 'tenant-b')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('tier=tenant: a platform admin with no working tenant and no ?tenantId= is still a 400', async () => {
    const { controller, service } = makeController({ user: SUPER });
    await expect(controller.getTaskDefaults('text.generation', 'tenant')).rejects.toBeInstanceOf(BadRequestException);
    expect(service.getTaskDefaults).not.toHaveBeenCalled();
  });
});

describe('PUT tasks/:taskKey/defaults', () => {
  beforeEach(() => vi.clearAllMocks());

  it('prefers the If-Match version over the body and forwards the tier and candidates', async () => {
    const { controller, service } = makeController({ user: TENANT_ADMIN, tenantId: 'tenant-a' });
    const body = { tier: 'tenant' as const, candidates: [{ modelId: 'm-1' }], expectedVersion: 2 };
    await controller.replaceTaskDefaults('stt.transcribe', body, 7);
    expect(service.replaceTaskDefaults).toHaveBeenCalledWith('tenant-a', 'stt.transcribe', { ...body, expectedVersion: 7 });
  });

  it('falls back to the body version when no header is present', async () => {
    const { controller, service } = makeController({ user: SUPER, tenantId: 'working' });
    const body = { tier: 'system' as const, candidates: [{ modelId: 'm-1' }], expectedVersion: 3 };
    await controller.replaceTaskDefaults('text.generation', body, undefined);
    // F-2: the system tier is scoped to SYSTEM, never to the platform admin's working (customer) tenant.
    expect(service.replaceTaskDefaults).toHaveBeenCalledWith(SYSTEM, 'text.generation', body);
  });

  it('tier=system: a platform admin with NO working tenant can replace the platform default (no 400)', async () => {
    const { controller, service } = makeController({ user: SUPER });
    const body = { tier: 'system' as const, candidates: [{ modelId: 'm-1' }] };
    await controller.replaceTaskDefaults('text.generation', body, 4);
    expect(service.replaceTaskDefaults).toHaveBeenCalledWith(SYSTEM, 'text.generation', { ...body, expectedVersion: 4 });
  });

  it('400s an unknown task key', async () => {
    const { controller, service } = makeController({ user: SUPER, tenantId: 'working' });
    await expect(controller.replaceTaskDefaults('nope', { tier: 'system', candidates: [{ modelId: 'm' }] }, 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(service.replaceTaskDefaults).not.toHaveBeenCalled();
  });

  it('is a PUT on tasks/:taskKey/defaults that requires If-Match', () => {
    expect(Reflect.getMetadata(PATH_METADATA, proto.replaceTaskDefaults)).toBe('tasks/:taskKey/defaults');
    expect(Reflect.getMetadata(METHOD_METADATA, proto.replaceTaskDefaults)).toBe(RequestMethod.PUT);
    const keys = Reflect.getMetadataKeys(proto.replaceTaskDefaults).map(String);
    expect(keys.some((key) => /if-?match/i.test(key))).toBe(true);
  });
});

describe('the projection and the count', () => {
  it('delegate to the service', async () => {
    const { controller, service } = makeController({ user: SUPER, tenantId: 'working' });
    await controller.getPlatformTaskDefaults();
    await controller.countTenantOverrides();
    expect(service.getPlatformTaskDefaults).toHaveBeenCalledTimes(1);
    expect(service.countTenantOverrides).toHaveBeenCalledTimes(1);
  });

  it('sit before `:id`, so their literal paths are never captured as an id', () => {
    const order = Object.getOwnPropertyNames(AiRoutingPolicyAdminController.prototype);
    expect(order.indexOf('getPlatformTaskDefaults')).toBeLessThan(order.indexOf('getById'));
    expect(order.indexOf('countTenantOverrides')).toBeLessThan(order.indexOf('getById'));
    expect(Reflect.getMetadata(PATH_METADATA, proto.getPlatformTaskDefaults)).toBe('platform-defaults');
    expect(Reflect.getMetadata(PATH_METADATA, proto.countTenantOverrides)).toBe('tenant-overrides');
  });
});

describe('declared authorization', () => {
  const permissionsOf = (method: string) => new Reflector().getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [proto[method], AiRoutingPolicyAdminController]);

  it.each(['getTaskDefaults', 'getPlatformTaskDefaults'])('%s is readable with tenant-scoped GlobalSetting', (method) => {
    expect(permissionsOf(method)).toEqual([expect.objectContaining({ subject: 'GlobalSetting', action: 'read' })]);
  });

  it('replaceTaskDefaults is writable with tenant-scoped GlobalSetting (the service gates the tier and key)', () => {
    expect(permissionsOf('replaceTaskDefaults')).toEqual([expect.objectContaining({ subject: 'GlobalSetting', action: 'manage' })]);
  });

  it('countTenantOverrides keeps manage:AiRoutingPolicy, which no tenant admin holds', () => {
    expect(permissionsOf('countTenantOverrides')).toEqual([expect.objectContaining({ subject: 'AiRoutingPolicy', action: 'manage' })]);
  });
});
