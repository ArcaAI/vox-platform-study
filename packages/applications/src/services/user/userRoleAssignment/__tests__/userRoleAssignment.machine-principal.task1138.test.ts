/**
 * TASK-1138 — role assignment by a machine principal.
 *
 * A service account lives on the `serviceAccount` CLS key, never on `user`
 * (`unified-auth.guard.ts`), so `requestUser` is null for it. These tests state
 * what must hold for that caller: the role-tier and target-tenant guards apply.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { DataNotFoundException } from '@arcaai/exceptions';
import { UserRoleAssignmentFactory } from '@arcaai/domains';
import { UserRoleAssignmentService } from '../userRoleAssignment.service';
import { serviceAccountPolicyRules } from '../../../serviceAccount/service-account-scopes.registry';

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  return {
    ...actual,
    UserRoleAssignmentFactory: {
      CreateUserRoleAssignment: vi.fn((data) => ({ ...data, id: 'new-assignment', toObject: () => ({ id: 'new-assignment' }) })),
    },
  };
});

const TENANT = 'tenant-1';

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockEventEmitter = { emit: vi.fn() };
const mockRepository = {
  findById: vi.fn(),
  findFirst: vi.fn(),
  findAll: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  restore: vi.fn(),
  update: vi.fn(),
  softDelete: vi.fn(),
};
const mockDatabaseService = {
  baseClient: {
    role: { findUnique: vi.fn() },
    userRoleAssignment: { findFirst: vi.fn(), findMany: vi.fn() },
  },
};

describe('TASK-1138 role assignment by a service account', () => {
  let service: UserRoleAssignmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockClsService.get.mockImplementation((key: string) => {
      switch (key) {
        case 'serviceAccount':
          return { id: 'sa-1', clientId: 'alaas', scopes: ['svc:admin:user:write'], workingTenantId: TENANT };
        case 'tenantId':
          return TENANT;
        default:
          return null;
      }
    });
    mockRepository.findFirst.mockRejectedValue(new DataNotFoundException('UserRoleAssignment', 'none'));
    mockRepository.create.mockResolvedValue({ id: 'written', userId: 'target', toObject: () => ({ id: 'written' }) });
    mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([]);
    service = new UserRoleAssignmentService(mockRepository as any, mockEventEmitter as any, mockClsService as any, mockDatabaseService as any);
  });

  it('precondition: svc:admin:user:write opens the route gate on manage:UserRoleAssignment', () => {
    expect(serviceAccountPolicyRules(['svc:admin:user:write'])).toContainEqual({ action: 'manage', subject: 'UserRoleAssignment' });
  });

  it('AC-1: refuses the SUPER_ADMIN role and writes nothing', async () => {
    mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

    await expect(service.create({ userId: 'target', roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

    expect(UserRoleAssignmentFactory.CreateUserRoleAssignment).not.toHaveBeenCalled();
    expect(mockRepository.create).not.toHaveBeenCalled();
    expect(mockRepository.restore).not.toHaveBeenCalled();
  });

  it('AC-2: refuses a target user whose memberships are all in another tenant', async () => {
    mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });
    mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([{ tenantId: 'tenant-2' }]);

    await expect(service.create({ userId: 'foreign-user', roleId: 'role-doc' })).rejects.toBeInstanceOf(ForbiddenException);

    expect(mockRepository.create).not.toHaveBeenCalled();
  });

  it('AC-5: still assigns a tenant-scoped role to a user in its own tenant', async () => {
    mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });
    mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([{ tenantId: TENANT }]);

    const result = await service.create({ userId: 'member', roleId: 'role-doc' });

    expect(result.id).toBe('written');
    expect(mockRepository.create).toHaveBeenCalledTimes(1);
  });
});
