/**
 * TASK-1138 — `POST admin/tenants/provision` in `existing` mode, by a machine.
 *
 * The role assignment refuses a target who belongs elsewhere, but by then the tenant
 * exists and has to be purged. The refusal must come before anything is created.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { ResourceStatusType, TenantPlan } from '@arcaai/domains';
import { TenantOnboardingService } from '../tenantOnboarding.service';

function clsWith(initial: Record<string, unknown>) {
  const store = new Map<string, unknown>(Object.entries(initial));
  return {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key: string) => store.get(key)),
  };
}

const INPUT = {
  tenantName: 'Acme',
  tenantKey: 'acme',
  plan: TenantPlan.STARTER,
  admin: { kind: 'existing' as const, userId: 'existing-user' },
  actor: { userId: undefined as unknown as string, tenantId: '' },
};

describe('TASK-1138 tenant provisioning with an existing admin, by a machine', () => {
  const tenantService = { create: vi.fn(), purgeFailedProvisioning: vi.fn() };
  const userService = { fetchById: vi.fn(), create: vi.fn() };
  const userRoleAssignmentService = { create: vi.fn(), findActiveTenantIdsForUser: vi.fn() };
  const departmentRepository = { findByCode: vi.fn() };
  const userDepartmentRepository = { create: vi.fn() };

  const build = (cls: ReturnType<typeof clsWith>) =>
    new TenantOnboardingService(
      tenantService as never,
      userService as never,
      userRoleAssignmentService as never,
      departmentRepository as never,
      userDepartmentRepository as never,
      { emit: vi.fn() } as never,
      cls as never,
    );

  beforeEach(() => {
    vi.clearAllMocks();
    userService.fetchById.mockResolvedValue({ id: 'existing-user', resourceStatus: ResourceStatusType.ENABLED });
    tenantService.create.mockResolvedValue({ id: 'new-tenant', key: 'acme' });
    departmentRepository.findByCode.mockResolvedValue({ id: 'gen-dept' });
    userDepartmentRepository.create.mockResolvedValue({ id: 'link', toObject: () => ({ id: 'link' }) });
    userRoleAssignmentService.create.mockResolvedValue({ id: 'assignment' });
  });

  it.each([
    ['service account', { serviceAccount: { id: 'sa-1', roles: [] } }],
    ['platform account with the superAdmin flag', { serviceAccount: { id: 'sa-1', roles: ['SUPER_ADMIN'] } }],
  ])('%s: a user who belongs elsewhere is 403 before a tenant is created, so nothing is purged', async (_name, context) => {
    userRoleAssignmentService.findActiveTenantIdsForUser.mockResolvedValue(['other-tenant']);

    await expect(build(clsWith(context)).provisionTenantWithAdmin(INPUT)).rejects.toBeInstanceOf(ForbiddenException);

    expect(tenantService.create).not.toHaveBeenCalled();
    expect(tenantService.purgeFailedProvisioning).not.toHaveBeenCalled();
    expect(userRoleAssignmentService.create).not.toHaveBeenCalled();
  });

  it('a machine can still make a user with no membership the admin of the new tenant', async () => {
    userRoleAssignmentService.findActiveTenantIdsForUser.mockResolvedValue([]);

    await expect(build(clsWith({ serviceAccount: { id: 'sa-1', roles: [] } })).provisionTenantWithAdmin(INPUT)).resolves.toMatchObject({
      adminUserId: 'existing-user',
    });

    expect(tenantService.create).toHaveBeenCalledTimes(1);
  });

  it('a human SUPER_ADMIN can still adopt a user who belongs elsewhere, with no pre-check read', async () => {
    await expect(build(clsWith({ user: { id: 'u-2', roles: ['SUPER_ADMIN'] } })).provisionTenantWithAdmin(INPUT)).resolves.toMatchObject({
      adminUserId: 'existing-user',
    });

    expect(userRoleAssignmentService.findActiveTenantIdsForUser).not.toHaveBeenCalled();
  });
});
