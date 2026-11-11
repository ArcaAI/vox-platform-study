/**
 * TASK-1166 AC-D1/D3: `admin/inference-requests` and `admin/inference-activity/*` — read-only. A platform
 * admin with no working tenant reads EVERY tenant; with one selected, that tenant; naming one with
 * `?tenantId=` wins. A tenant admin is pinned to its own tenant, and a foreign `?tenantId=` is a 404
 * (404-over-403). The unknown-tenant 404 is the service's (it needs the tenant table).
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { API_KEY_FORBIDDEN, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';

import { InferenceActivityController, InferenceRequestController } from '../ai-inference-activity.controller';

type Ctx = { user?: { roles?: string[]; tenantId?: string } | null; tenantId?: string };

const SUPER = { roles: ['SUPER_ADMIN'], tenantId: '' };
const TENANT_ADMIN = { roles: ['TENANT_ADMIN'], tenantId: 'tenant-a' };
const WINDOW = { from: '2026-11-01T00:00:00.000Z', to: '2026-11-02T00:00:00.000Z' };

function setup(ctx: Ctx) {
  const service = {
    listRequests: vi.fn().mockResolvedValue({ data: [], nextCursor: null, hasMore: false, limit: 10 }),
    getRequest: vi.fn().mockResolvedValue({}),
    summary: vi.fn().mockResolvedValue({}),
    providers: vi.fn().mockResolvedValue({}),
    listAttempts: vi.fn().mockResolvedValue({ data: [], nextCursor: null, hasMore: false, limit: 10 }),
  };
  const cls = { get: vi.fn((key: string) => (ctx as Record<string, unknown>)[key]) };
  return {
    service,
    requests: new InferenceRequestController(service as never, cls as never),
    activity: new InferenceActivityController(service as never, cls as never),
  };
}

const handlersOf = (target: { prototype: object }): string[] =>
  Object.getOwnPropertyNames(target.prototype).filter((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(target.prototype, name);
    return name !== 'constructor' && Reflect.hasMetadata(METHOD_METADATA, descriptor!.value as object);
  });

describe.each([
  ['InferenceRequestController', InferenceRequestController, 'admin/inference-requests', ['list', 'get']],
  ['InferenceActivityController', InferenceActivityController, 'admin/inference-activity', ['summary', 'providers', 'attempts', 'breakdown']],
] as const)('%s', (_name, controller, path, handlers) => {
  it('reuses the attempt plane gate: read:AgentTrajectory, jwt or service account, never an API key', () => {
    const reflector = new Reflector();
    expect(Reflect.getMetadata(PATH_METADATA, controller)).toBe(path);
    expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [controller])).toEqual([{ action: 'read', subject: 'AgentTrajectory' }]);
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, controller)).toBe(true);
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_REQUIRED_SCOPES, controller)).toEqual(['svc:admin:agent-trajectory:read']);
  });

  it('exposes GET handlers only', () => {
    expect(handlersOf(controller)).toEqual([...handlers]);
    for (const name of handlers) {
      const handler = Object.getOwnPropertyDescriptor(controller.prototype, name)!.value as object;
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(0); // RequestMethod.GET
    }
  });
});

describe('scope resolution', () => {
  it('lets a platform admin with no working tenant read every tenant', async () => {
    const { requests, activity, service } = setup({ user: SUPER, tenantId: '' });

    await requests.list({ ...WINDOW, status: 'error' });
    await activity.summary({ ...WINDOW });
    await activity.providers({ ...WINDOW });
    await requests.get('req-1', {});

    expect(service.listRequests).toHaveBeenCalledWith(undefined, { ...WINDOW, status: 'error' });
    expect(service.summary).toHaveBeenCalledWith(undefined, WINDOW);
    expect(service.providers).toHaveBeenCalledWith(undefined, WINDOW);
    expect(service.getRequest).toHaveBeenCalledWith(undefined, 'req-1');
  });

  it('reads the working tenant a platform admin has selected', async () => {
    const { requests, service } = setup({ user: SUPER, tenantId: 'tenant-w' });

    await requests.list({ ...WINDOW });

    expect(service.listRequests).toHaveBeenCalledWith('tenant-w', WINDOW);
  });

  it('lets a platform admin name any tenant, over the working one', async () => {
    const { requests, activity, service } = setup({ user: SUPER, tenantId: 'tenant-w' });

    await requests.list({ ...WINDOW, tenantId: 'tenant-b' });
    await activity.providers({ ...WINDOW, tenantId: 'tenant-b' });
    await requests.get('req-1', { tenantId: 'tenant-b' });

    expect(service.listRequests).toHaveBeenCalledWith('tenant-b', WINDOW);
    expect(service.providers).toHaveBeenCalledWith('tenant-b', WINDOW);
    expect(service.getRequest).toHaveBeenCalledWith('tenant-b', 'req-1');
  });

  it('pins a tenant admin to its own tenant, named or not', async () => {
    const { requests, activity, service } = setup({ user: TENANT_ADMIN, tenantId: 'tenant-a' });

    await requests.list({ ...WINDOW });
    await activity.summary({ ...WINDOW, tenantId: 'tenant-a' });
    await requests.get('req-1', {});

    expect(service.listRequests).toHaveBeenCalledWith('tenant-a', WINDOW);
    expect(service.summary).toHaveBeenCalledWith('tenant-a', WINDOW);
    expect(service.getRequest).toHaveBeenCalledWith('tenant-a', 'req-1');
  });

  it.each([
    ['list', (c: ReturnType<typeof setup>) => c.requests.list({ ...WINDOW, tenantId: 'tenant-b' })],
    ['get', (c: ReturnType<typeof setup>) => c.requests.get('req-1', { tenantId: 'tenant-b' })],
    ['summary', (c: ReturnType<typeof setup>) => c.activity.summary({ ...WINDOW, tenantId: 'tenant-b' })],
    ['providers', (c: ReturnType<typeof setup>) => c.activity.providers({ ...WINDOW, tenantId: 'tenant-b' })],
    ['attempts', (c: ReturnType<typeof setup>) => c.activity.attempts({ ...WINDOW, tenantId: 'tenant-b' })],
  ])('hides a foreign tenant behind a 404 on %s', async (_name, call) => {
    const ctx = setup({ user: TENANT_ADMIN, tenantId: 'tenant-a' });

    await expect(call(ctx)).rejects.toThrow(NotFoundException);
    for (const read of Object.values(ctx.service)) expect(read).not.toHaveBeenCalled();
  });

  it('refuses a caller with no tenant context at all', async () => {
    const { requests } = setup({ user: { roles: ['TENANT_ADMIN'] } });

    await expect(requests.list({ ...WINDOW })).rejects.toThrow(BadRequestException);
  });
});

describe('GET admin/inference-activity/attempts (TASK-1166 L3, the Attempts tab)', () => {
  it('is mounted at `attempts`', () => {
    const handler = Object.getOwnPropertyDescriptor(InferenceActivityController.prototype, 'attempts')!.value as object;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('attempts');
  });

  it('reads every tenant for a platform admin with no working tenant, and passes the filters through', async () => {
    const { activity, service } = setup({ user: SUPER, tenantId: '' });

    await activity.attempts({ ...WINDOW, agentSlug: '-', status: 'error', tier: 'fallback-model' });

    expect(service.listAttempts).toHaveBeenCalledWith(undefined, { ...WINDOW, agentSlug: '-', status: 'error', tier: 'fallback-model' });
  });

  it('pins a tenant admin to its own tenant', async () => {
    const { activity, service } = setup({ user: TENANT_ADMIN, tenantId: 'tenant-a' });

    await activity.attempts({ ...WINDOW });

    expect(service.listAttempts).toHaveBeenCalledWith('tenant-a', WINDOW);
  });
});
