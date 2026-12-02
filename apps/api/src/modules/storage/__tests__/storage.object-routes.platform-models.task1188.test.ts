/**
 * TASK-1188 A3 / A4 — the platform models bucket `hope-models` behind the storage OBJECT routes.
 *
 * CHARACTERISATION PINS: the code already behaved like this before TASK-1188; these tests pin it. The
 * object routes are guarded by `@TenantOwnedResource({ modelName: 'TenantBucket', lookup: 'name' })`,
 * enforced by `TenantOwnedResourceInterceptor`, so the tests drive the REAL interceptor with the REAL route
 * metadata read off `StorageController`:
 *
 * - A3: a tenant admin listing or reading objects in `hope-models` gets 404 (`NotFoundException`, never
 *   403), whether the bucket is unregistered or registered to the SYSTEM tier (TASK-967 adoption).
 * - A4: an unscoped platform admin (SUPER_ADMIN, no working tenant) may LIST its objects (the storage
 *   browser's `scope: 'super-admin'` bypass, list only), and every write — upload, delete — is refused
 *   (404) before the handler runs. Reading a presigned URL is not part of the bypass either.
 */
import 'reflect-metadata';
import { ForbiddenException, NotFoundException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TenantOwnedResourceInterceptor } from '../../../common/tenant-owned-resource.interceptor';
import { StorageController } from '../storage.controller';

const MODELS_BUCKET = 'hope-models';
const TENANT_A = '11111111-1111-1111-1111-111111111111';

type Handler = 'listFiles' | 'getFileInfo' | 'uploadFile' | 'deleteFile' | 'getBucket';

function harness(options: { cls: Record<string, unknown>; registeredTo?: string | null }) {
  const tenantBucket = {
    findById: vi.fn(),
    findByName: vi.fn(async (name: string) =>
      name === MODELS_BUCKET && options.registeredTo ? { id: 'tb-models', name, tenantId: options.registeredTo } : null,
    ),
  };
  const interceptor = new TenantOwnedResourceInterceptor(
    new Reflector(),
    { get: vi.fn((key: string) => options.cls[key]) } as never,
    tenantBucket as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const next: CallHandler = { handle: vi.fn(() => of('handled')) };
  const run = (handler: Handler) => {
    const ctx = {
      getHandler: () => StorageController.prototype[handler],
      getClass: () => StorageController,
      switchToHttp: () => ({ getRequest: () => ({ params: { name: MODELS_BUCKET, key: 'whisper/model.safetensors' } }) }),
    } as unknown as ExecutionContext;
    return interceptor.intercept(ctx, next).then((obs) => firstValueFrom(obs));
  };
  return { run, next, tenantBucket };
}

const tenantAdmin = { tenantId: TENANT_A, user: { id: 'ta-1', roles: ['TENANT_ADMIN'] } };
const unscopedPlatformAdmin = { user: { id: 'sa-1', roles: ['SUPER_ADMIN'] } };

describe('A3 — a tenant admin cannot see hope-models objects (404, not 403)', () => {
  it.each([
    ['unregistered', null],
    ['registered to SYSTEM (TASK-967 adoption)', SYSTEM_TENANT_ID],
  ])('bucket %s: list and read are 404', async (_label, registeredTo) => {
    const { run, next } = harness({ cls: tenantAdmin, registeredTo });

    for (const handler of ['listFiles', 'getFileInfo', 'getBucket'] as const) {
      const attempt = run(handler);
      await expect(attempt).rejects.toBeInstanceOf(NotFoundException);
      await expect(run(handler)).rejects.not.toBeInstanceOf(ForbiddenException);
    }
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('writes are 404 too', async () => {
    const { run, next } = harness({ cls: tenantAdmin, registeredTo: SYSTEM_TENANT_ID });

    await expect(run('uploadFile')).rejects.toBeInstanceOf(NotFoundException);
    await expect(run('deleteFile')).rejects.toBeInstanceOf(NotFoundException);
    expect(next.handle).not.toHaveBeenCalled();
  });
});

describe('A4 — an unscoped platform admin lists hope-models read-only', () => {
  it('may list its objects', async () => {
    const { run, next } = harness({ cls: unscopedPlatformAdmin, registeredTo: SYSTEM_TENANT_ID });

    await expect(run('listFiles')).resolves.toBe('handled');
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it('every write is refused before the handler runs', async () => {
    const { run, next } = harness({ cls: unscopedPlatformAdmin, registeredTo: SYSTEM_TENANT_ID });

    await expect(run('uploadFile')).rejects.toBeInstanceOf(NotFoundException);
    await expect(run('deleteFile')).rejects.toBeInstanceOf(NotFoundException);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('the listing bypass is for SUPER_ADMIN only: an unscoped non-admin is 404', async () => {
    const { run } = harness({ cls: { user: { id: 'u-1', roles: ['DOCTOR'] } }, registeredTo: SYSTEM_TENANT_ID });

    await expect(run('listFiles')).rejects.toBeInstanceOf(NotFoundException);
  });
});
