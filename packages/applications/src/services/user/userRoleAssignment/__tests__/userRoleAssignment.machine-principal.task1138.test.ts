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
const SYSTEM_TENANT = '00000000-0000-0000-0000-000000000000';
const SERVICE_ACCOUNT = { id: 'sa-1', clientId: 'alaas', scopes: ['svc:admin:user:write'], roles: [], workingTenantId: TENANT };
const SUPER_ADMIN_ACCOUNT = { ...SERVICE_ACCOUNT, roles: ['SUPER_ADMIN'] };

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

/** Only the keys named here exist in CLS: `{}` is a system or bootstrap path with no principal. */
function withContext(context: Record<string, unknown>) {
  mockClsService.get.mockImplementation((key: string) => context[key] ?? null);
}

describe('TASK-1138 role assignment by a service account', () => {
  let service: UserRoleAssignmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT });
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

  describe('OD-1: never, with no exception', () => {
    it('refuses SUPER_ADMIN for a platform account whose persisted superAdmin flag put it in principal.roles', async () => {
      withContext({ serviceAccount: SUPER_ADMIN_ACCOUNT, tenantId: TENANT });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

      await expect(service.create({ userId: 'target', roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.create).not.toHaveBeenCalled();
    });

    it('refuses a foreign target for that same account', async () => {
      withContext({ serviceAccount: SUPER_ADMIN_ACCOUNT, tenantId: TENANT });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });
      mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([{ tenantId: 'tenant-2' }]);

      await expect(service.create({ userId: 'foreign-user', roleId: 'role-doc' })).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.create).not.toHaveBeenCalled();
    });

    it('is not lifted by the elevated session tenant onboarding sets next to the machine principal', async () => {
      withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT, user: { id: undefined, roles: ['SUPER_ADMIN'] } });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

      await expect(service.create({ userId: 'target', roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.create).not.toHaveBeenCalled();
    });

    it('refuses an explicit cross-tenant request under that same elevated session', async () => {
      withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT, user: { id: undefined, roles: ['SUPER_ADMIN'] } });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });
      mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([{ tenantId: TENANT }]);

      await expect(service.create({ userId: 'member', roleId: 'role-doc', tenantId: 'tenant-2' })).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('other machine shapes', () => {
    it('refuses SUPER_ADMIN for an API key with no bound user: nothing lands on `user` for it either', async () => {
      withContext({ apiKey: { id: 'key-1', scopes: ['admin:user:write'] }, tenantId: TENANT });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

      await expect(service.create({ userId: 'target', roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.create).not.toHaveBeenCalled();
    });

    it('refuses any role at the SYSTEM tier: the policy engine loads a SYSTEM row in every tenant', async () => {
      withContext({ serviceAccount: { ...SERVICE_ACCOUNT, workingTenantId: SYSTEM_TENANT }, tenantId: SYSTEM_TENANT });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'TENANT_ADMIN' });

      await expect(service.create({ userId: 'fresh-user', roleId: 'role-admin' })).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.create).not.toHaveBeenCalled();
    });

    it('refuses when no working tenant is known, rather than skipping the target check', async () => {
      withContext({ serviceAccount: SERVICE_ACCOUNT });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });
      mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([{ tenantId: 'tenant-2' }]);

      await expect(service.create({ userId: 'foreign-user', roleId: 'role-doc' })).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.create).not.toHaveBeenCalled();
    });

    it('AC-5: still onboards a user with no membership yet into its own tenant', async () => {
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });
      mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([]);

      await expect(service.create({ userId: 'fresh-user', roleId: 'role-doc' })).resolves.toMatchObject({ id: 'written' });
    });
  });

  describe('AC-6: human and system paths are unchanged', () => {
    it('human TENANT_ADMIN: SUPER_ADMIN refused', async () => {
      withContext({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

      await expect(service.create({ userId: 'target', roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('human TENANT_ADMIN: foreign target refused', async () => {
      withContext({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });
      mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([{ tenantId: 'tenant-2' }]);

      await expect(service.create({ userId: 'foreign-user', roleId: 'role-doc' })).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('human TENANT_ADMIN: a tenant-scoped role on a member is written', async () => {
      withContext({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT });
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });
      mockDatabaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([{ tenantId: TENANT }]);

      await expect(service.create({ userId: 'member', roleId: 'role-doc' })).resolves.toMatchObject({ id: 'written' });
    });

    it('human SUPER_ADMIN: may assign SUPER_ADMIN to a foreign user, with no guard read', async () => {
      withContext({ user: { id: 'u-2', roles: ['SUPER_ADMIN'] }, tenantId: TENANT });

      await expect(service.create({ userId: 'foreign-user', roleId: 'role-super' })).resolves.toMatchObject({ id: 'written' });

      expect(mockDatabaseService.baseClient.role.findUnique).not.toHaveBeenCalled();
    });

    it('human SUPER_ADMIN: may name another tenant explicitly and may write at the SYSTEM tier', async () => {
      withContext({ user: { id: 'u-2', roles: ['SUPER_ADMIN'] }, tenantId: SYSTEM_TENANT });

      await expect(service.create({ userId: 'target', roleId: 'role-super', tenantId: 'tenant-2' })).resolves.toMatchObject({ id: 'written' });
      await expect(service.create({ userId: 'target', roleId: 'role-super' })).resolves.toMatchObject({ id: 'written' });
    });

    it('system or bootstrap path with no principal: no guard runs, with or without a tenant', async () => {
      withContext({ tenantId: TENANT });
      await expect(service.create({ userId: 'target', roleId: 'role-super' })).resolves.toMatchObject({ id: 'written' });

      withContext({});
      await expect(service.create({ userId: 'target', roleId: 'role-super' })).resolves.toMatchObject({ id: 'written' });

      expect(mockDatabaseService.baseClient.role.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('AC-7: role removal', () => {
    const assignment = (over: Record<string, unknown> = {}) => ({ id: 'a-1', userId: 'target', roleId: 'role-doc', tenantId: TENANT, ...over });

    beforeEach(() => {
      mockRepository.softDelete.mockResolvedValue({ id: 'a-1', userId: 'target', toObject: () => ({ id: 'a-1' }) });
    });

    it('a machine gets 403 removing a SUPER_ADMIN assignment in its own tenant, and nothing is deleted', async () => {
      mockRepository.findById.mockResolvedValue(assignment({ roleId: 'role-super' }));
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

      await expect(service.deleteById('a-1')).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a machine with the superAdmin flag gets the same 403', async () => {
      withContext({ serviceAccount: SUPER_ADMIN_ACCOUNT, tenantId: TENANT });
      mockRepository.findById.mockResolvedValue(assignment({ roleId: 'role-super' }));
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

      await expect(service.deleteById('a-1')).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a machine gets 404 for a row the tenant-scoped read cannot see, the same as for an unknown id', async () => {
      mockRepository.findById.mockRejectedValue(new DataNotFoundException('UserRoleAssignment', 'a-1'));

      await expect(service.deleteById('a-1')).rejects.toBeInstanceOf(DataNotFoundException);

      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a machine gets 404 for a foreign row even if the read returns it, and a foreign SUPER_ADMIN row is not a 403', async () => {
      mockRepository.findById.mockResolvedValue(assignment({ tenantId: 'tenant-2', roleId: 'role-super' }));
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

      await expect(service.deleteById('a-1')).rejects.toBeInstanceOf(DataNotFoundException);

      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a machine working at the SYSTEM tier gets 403 for every id', async () => {
      withContext({ serviceAccount: { ...SERVICE_ACCOUNT, workingTenantId: SYSTEM_TENANT }, tenantId: SYSTEM_TENANT });
      mockRepository.findById.mockResolvedValue(assignment({ tenantId: SYSTEM_TENANT }));
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });

      await expect(service.deleteById('a-1')).rejects.toBeInstanceOf(ForbiddenException);

      expect(mockRepository.softDelete).not.toHaveBeenCalled();
    });

    it('a machine may still remove a tenant-scoped assignment in its own tenant', async () => {
      mockRepository.findById.mockResolvedValue(assignment());
      mockDatabaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DOCTOR' });

      await expect(service.deleteById('a-1')).resolves.toMatchObject({ id: 'a-1' });

      expect(mockRepository.softDelete).toHaveBeenCalledWith('a-1');
    });

    it.each([
      ['human TENANT_ADMIN', { user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT }],
      ['human SUPER_ADMIN', { user: { id: 'u-2', roles: ['SUPER_ADMIN'] }, tenantId: TENANT }],
      ['no principal', {}],
    ])('AC-6: %s deletes straight through, with no guard read', async (_name, context) => {
      withContext(context);

      await expect(service.deleteById('a-1')).resolves.toMatchObject({ id: 'a-1' });

      expect(mockRepository.findById).not.toHaveBeenCalled();
      expect(mockRepository.softDelete).toHaveBeenCalledWith('a-1');
    });
  });
});
