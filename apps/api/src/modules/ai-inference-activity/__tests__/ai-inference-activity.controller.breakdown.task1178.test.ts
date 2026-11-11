/**
 * TASK-1178 C-3 — `GET admin/inference-activity/breakdown`: same gate and scope rules as the existing
 * activity routes (platform admin reads every tenant, a tenant admin is pinned, a foreign tenant is a 404).
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { API_KEY_FORBIDDEN } from '@arcaai/applications';

import { InferenceActivityController } from '../ai-inference-activity.controller';

const SUPER = { roles: ['SUPER_ADMIN'], tenantId: '' };
const TENANT_ADMIN = { roles: ['TENANT_ADMIN'], tenantId: 'tenant-a' };
const QUERY = { from: '2026-11-02T00:00:00.000Z', to: '2026-11-03T00:00:00.000Z', groupBy: 'model' as const };

function setup(ctx: { user: object; tenantId?: string }) {
  const service = { breakdown: vi.fn().mockResolvedValue({ groups: [] }) };
  const cls = { get: vi.fn((key: string) => (ctx as Record<string, unknown>)[key]) };
  return { service, controller: new InferenceActivityController(service as never, cls as never) };
}

describe('InferenceActivityController.breakdown', () => {
  it('is a GET at admin/inference-activity/breakdown behind the class gate (no API key)', () => {
    const handler = Object.getOwnPropertyDescriptor(InferenceActivityController.prototype, 'breakdown')!.value as object;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('breakdown');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(0);
    expect(Reflect.getMetadata(PATH_METADATA, InferenceActivityController)).toBe('admin/inference-activity');
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, InferenceActivityController)).toBe(true);
  });

  it('lets a platform admin with no working tenant read every tenant, passing the filters through', async () => {
    const { controller, service } = setup({ user: SUPER, tenantId: '' });
    await controller.breakdown({ ...QUERY, measure: 'gpuSeconds', service: 'stt' });
    expect(service.breakdown).toHaveBeenCalledWith(undefined, { ...QUERY, measure: 'gpuSeconds', service: 'stt' });
  });

  it('lets a platform admin name a tenant', async () => {
    const { controller, service } = setup({ user: SUPER, tenantId: '' });
    await controller.breakdown({ ...QUERY, tenantId: 'tenant-b' });
    expect(service.breakdown).toHaveBeenCalledWith('tenant-b', QUERY);
  });

  it('pins a tenant admin to its own tenant and makes a foreign tenant a 404', async () => {
    const { controller, service } = setup({ user: TENANT_ADMIN, tenantId: 'tenant-a' });
    await controller.breakdown(QUERY);
    expect(service.breakdown).toHaveBeenCalledWith('tenant-a', QUERY);
    await expect(controller.breakdown({ ...QUERY, tenantId: 'tenant-b' })).rejects.toBeInstanceOf(NotFoundException);
  });
});
