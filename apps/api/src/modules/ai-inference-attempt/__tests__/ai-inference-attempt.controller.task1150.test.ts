/**
 * `GET admin/inference-attempts` — read-only. A tenant admin reads its own tenant, a platform admin
 * names one, and a foreign `?tenantId=` is a 404, not a 403 (it hides that the tenant exists).
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { API_KEY_FORBIDDEN, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';

import { AiInferenceAttemptController } from '../ai-inference-attempt.controller';

type Ctx = { user?: { roles?: string[]; tenantId?: string } | null; tenantId?: string };

function setup(ctx: Ctx) {
  const page = { data: [], nextCursor: null, hasMore: false, limit: 10 };
  const service = { list: vi.fn().mockResolvedValue(page), recordBatch: vi.fn() };
  const cls = { get: vi.fn((key: string) => (ctx as Record<string, unknown>)[key]) };
  return { service, controller: new AiInferenceAttemptController(service as never, cls as never) };
}

const SUPER = { roles: ['SUPER_ADMIN'] };
const TENANT_ADMIN = { roles: ['TENANT_ADMIN'], tenantId: 'tenant-a' };

describe('AiInferenceAttemptController', () => {
  it('declares a read, jwt or service account, never an API key', () => {
    const reflector = new Reflector();
    expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [AiInferenceAttemptController])).toEqual([{ action: 'read', subject: 'AgentTrajectory' }]);
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, AiInferenceAttemptController)).toBe(true);
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_REQUIRED_SCOPES, AiInferenceAttemptController)).toEqual(['svc:admin:agent-trajectory:read']);
  });

  it('exposes reads only', () => {
    const handlers = Object.getOwnPropertyNames(AiInferenceAttemptController.prototype).filter((name) => {
      const descriptor = Object.getOwnPropertyDescriptor(AiInferenceAttemptController.prototype, name);
      return name !== 'constructor' && Reflect.hasMetadata(METHOD_METADATA, descriptor!.value as object);
    });
    expect(handlers).toEqual(['list']);
  });

  it('pins a tenant admin to its own tenant', async () => {
    const { controller, service } = setup({ user: TENANT_ADMIN, tenantId: 'tenant-a' });

    await controller.list({ status: 'error' });

    expect(service.list).toHaveBeenCalledWith('tenant-a', { status: 'error' });
  });

  it('answers a tenant admin naming its own tenant', async () => {
    const { controller, service } = setup({ user: TENANT_ADMIN, tenantId: 'tenant-a' });

    await controller.list({ tenantId: 'tenant-a' });

    expect(service.list).toHaveBeenCalledWith('tenant-a', {});
  });

  it('hides a foreign tenant behind a 404', async () => {
    const { controller, service } = setup({ user: TENANT_ADMIN, tenantId: 'tenant-a' });

    await expect(controller.list({ tenantId: 'tenant-b' })).rejects.toThrow(NotFoundException);
    expect(service.list).not.toHaveBeenCalled();
  });

  it('lets a platform admin name a tenant', async () => {
    const { controller, service } = setup({ user: SUPER });

    await controller.list({ tenantId: 'tenant-b', service: 'text' });

    expect(service.list).toHaveBeenCalledWith('tenant-b', { service: 'text' });
  });

  it('asks a platform admin with no working tenant to name one', async () => {
    const { controller } = setup({ user: SUPER });

    await expect(controller.list({})).rejects.toThrow(BadRequestException);
  });
});
