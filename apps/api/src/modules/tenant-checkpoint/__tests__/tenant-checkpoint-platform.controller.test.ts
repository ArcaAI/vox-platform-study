/**
 * TASK-1162 platform routes: every route is for a platform admin in a human session.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ForbiddenException } from '@nestjs/common';
import { API_KEY_FORBIDDEN, RecoverTenantRequest, SERVICE_ACCOUNT_FORBIDDEN, StartBulkRunRequest } from '@arcaai/applications';
import { TenantCheckpointPlatformController } from '../tenant-checkpoint-platform.controller';

const ACTOR = '60000000-0000-0000-0000-000000000099';
const TENANT = '1032a000-0000-4000-8000-000000001032';

function make(roles: string[]) {
  const bulk = { start: vi.fn(async () => ({ bulkRunId: 'r1', queued: 1, skipped: 0, failed: 0 })), getRun: vi.fn(async () => ({})), listRuns: vi.fn(async () => []) };
  const recovery = { listArchives: vi.fn(async () => []), adopt: vi.fn(async () => ({ id: 'c1', label: 'x', kind: 'MANUAL', origin: 'UPLOADED', status: 'PENDING', sizeBytes: null, createdAt: new Date(), updatedAt: new Date() })), recoverTenant: vi.fn(async () => ({})) };
  const checkpoints = { initRecoveryUpload: vi.fn(async () => ({})) };
  const cls = { get: vi.fn((k: string) => (k === 'user' ? { id: ACTOR, tenantId: TENANT, roles } : undefined)) };
  return { controller: new TenantCheckpointPlatformController(bulk as never, recovery as never, checkpoints as never, cls as never), bulk, recovery, checkpoints };
}

const ROUTES: Record<string, (c: TenantCheckpointPlatformController) => unknown> = {
  startRun: (c) => c.startRun({ includesMedia: true }),
  listRuns: (c) => c.listRuns(),
  getRun: (c) => c.getRun('r1'),
  listArchives: (c) => c.listArchives(),
  adopt: (c) => c.adopt({ objectKey: 'k' }),
  initRecoveryUpload: (c) => c.initRecoveryUpload({ tenantId: TENANT, filename: 'a.hcp', sizeBytes: 1 }),
  recoverTenant: (c) => c.recoverTenant('c1', { password: 'p', confirmationName: 'n' }),
};

describe('TenantCheckpointPlatformController', () => {
  it.each(Object.keys(ROUTES))('AC-5: %s refuses a tenant admin', async (name) => {
    const { controller } = make(['tenant_admin']);
    await expect(Promise.resolve().then(() => ROUTES[name](controller))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each(Object.keys(ROUTES))('%s serves a platform admin', async (name) => {
    const { controller } = make(['SUPER_ADMIN']);
    await expect(Promise.resolve().then(() => ROUTES[name](controller))).resolves.toBeDefined();
  });

  it('AC-5: no API key and no service account reach any route', () => {
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, TenantCheckpointPlatformController)).toBe(true);
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_FORBIDDEN, TenantCheckpointPlatformController)).toBe(true);
  });

  it('starts a run as the signed-in admin', async () => {
    const { controller, bulk } = make(['SUPER_ADMIN']);
    await controller.startRun({ includesMedia: false });
    expect(bulk.start).toHaveBeenCalledWith({ trigger: 'MANUAL', actorId: ACTOR, includesMedia: false });
  });

  it('a run must say whether it includes media', async () => {
    expect(await validate(plainToInstance(StartBulkRunRequest, {}))).not.toHaveLength(0);
    expect(await validate(plainToInstance(StartBulkRunRequest, { includesMedia: true }))).toHaveLength(0);
  });

  it('break-glass fields stay optional at the DTO, so a missing one is 428 from the service', async () => {
    expect(await validate(plainToInstance(RecoverTenantRequest, {}))).toHaveLength(0);
  });
});
