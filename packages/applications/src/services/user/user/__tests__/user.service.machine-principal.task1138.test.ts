/**
 * TASK-1138 AC-3 — creating a user with a role, by a machine principal.
 *
 * `UserService.create` writes the assignment through the repository, so it has
 * its own copy of the role-tier guard, and that copy had the same `requestUser`
 * condition as `UserRoleAssignmentService.create`.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { UserService } from '../user.service';

const TENANT = 'tenant-1';
const SYSTEM_TENANT = '00000000-0000-0000-0000-000000000000';
const SERVICE_ACCOUNT = { id: 'sa-1', clientId: 'alaas', scopes: ['svc:admin:user:write'], roles: [], workingTenantId: TENANT };

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockEventEmitter = { emit: vi.fn() };
const mockUserRepository = { create: vi.fn(), findByUsername: vi.fn() };
const mockUserRoleAssignmentRepository = { create: vi.fn() };
const mockUserDepartmentRepository = { create: vi.fn() };
const roleFindUnique = vi.fn();
const $transaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work({}));
const mockDatabaseService = { baseClient: { $transaction, role: { findUnique: roleFindUnique, findMany: vi.fn(async () => []) } } };
const mockUserProfileService = { upsertByUserId: vi.fn() };
const mockCryptoService = { hash: vi.fn(async (pw: string) => `hashed::${pw}`), verify: vi.fn() };
const mockAppSettings = { getValueWithDefault: vi.fn(<T>(_key: string, defaultValue: T): T => defaultValue) };

/** Only the keys named here exist in CLS: `{}` is a system or bootstrap path with no principal. */
function withContext(context: Record<string, unknown>) {
  mockClsService.get.mockImplementation((key: string) => context[key] ?? null);
}

const REQUEST = { username: 'new_user', password: 'Password123!', isServiceAccount: false, departmentId: 'dep-1' };

function expectNothingWritten() {
  expect($transaction).not.toHaveBeenCalled();
  expect(mockUserRepository.create).not.toHaveBeenCalled();
  expect(mockUserRoleAssignmentRepository.create).not.toHaveBeenCalled();
}

describe('TASK-1138 UserService.create by a machine principal', () => {
  let service: UserService;

  beforeEach(() => {
    vi.clearAllMocks();
    withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT });
    mockUserRepository.findByUsername.mockResolvedValue(null);
    mockUserRepository.create.mockResolvedValue({ id: 'new-user', createdAt: new Date(), toObject: () => ({ id: 'new-user' }) });
    mockUserRoleAssignmentRepository.create.mockResolvedValue({ id: 'written', createdAt: new Date(), toObject: () => ({ id: 'written' }) });
    mockUserDepartmentRepository.create.mockResolvedValue({ id: 'dep-link', createdAt: new Date(), toObject: () => ({ id: 'dep-link' }) });
    roleFindUnique.mockResolvedValue({ name: 'DOCTOR' });
    service = new UserService(
      mockUserRepository as any,
      mockUserRoleAssignmentRepository as any,
      mockUserDepartmentRepository as any,
      mockEventEmitter as any,
      mockClsService as any,
      mockDatabaseService as any,
      mockUserProfileService as any,
      mockCryptoService as any,
      mockAppSettings as any,
    );
  });

  it('AC-3: refuses the SUPER_ADMIN role and writes neither the user nor the assignment', async () => {
    roleFindUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

    await expect(service.create({ ...REQUEST, roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

    expectNothingWritten();
  });

  it('OD-1: refuses a platform account whose persisted superAdmin flag put it in principal.roles', async () => {
    withContext({ serviceAccount: { ...SERVICE_ACCOUNT, roles: ['SUPER_ADMIN'] }, tenantId: TENANT });
    roleFindUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

    await expect(service.create({ ...REQUEST, roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

    expectNothingWritten();
  });

  it('OD-1: is not lifted by the elevated session tenant onboarding sets next to the machine principal', async () => {
    withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT, user: { id: undefined, roles: ['SUPER_ADMIN'] } });
    roleFindUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

    await expect(service.create({ ...REQUEST, roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

    expectNothingWritten();
  });

  it('refuses an API key with no bound user the same way', async () => {
    withContext({ apiKey: { id: 'key-1', scopes: ['admin:user:write'] }, tenantId: TENANT });
    roleFindUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

    await expect(service.create({ ...REQUEST, roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

    expectNothingWritten();
  });

  it('refuses a role at the SYSTEM tier: the policy engine loads a SYSTEM row in every tenant', async () => {
    withContext({ serviceAccount: { ...SERVICE_ACCOUNT, workingTenantId: SYSTEM_TENANT }, tenantId: SYSTEM_TENANT });
    roleFindUnique.mockResolvedValue({ name: 'TENANT_ADMIN' });

    await expect(service.create({ ...REQUEST, roleId: 'role-admin' })).rejects.toBeInstanceOf(ForbiddenException);

    expectNothingWritten();
  });

  it('AC-5: still creates a user with a tenant-scoped role in its own tenant', async () => {
    await expect(service.create({ ...REQUEST, roleId: 'role-doc' })).resolves.toMatchObject({ id: 'new-user' });

    expect(mockUserRoleAssignmentRepository.create).toHaveBeenCalledTimes(1);
  });

  describe('AC-6: human and system paths are unchanged', () => {
    it('human TENANT_ADMIN: SUPER_ADMIN refused', async () => {
      withContext({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT });
      roleFindUnique.mockResolvedValue({ name: 'SUPER_ADMIN' });

      await expect(service.create({ ...REQUEST, roleId: 'role-super' })).rejects.toBeInstanceOf(ForbiddenException);

      expectNothingWritten();
    });

    it('human TENANT_ADMIN: a tenant-scoped role is written', async () => {
      withContext({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, tenantId: TENANT });

      await expect(service.create({ ...REQUEST, roleId: 'role-doc' })).resolves.toMatchObject({ id: 'new-user' });
    });

    it('human SUPER_ADMIN: may create a user with SUPER_ADMIN, with no guard read, and at the SYSTEM tier', async () => {
      withContext({ user: { id: 'u-2', roles: ['SUPER_ADMIN'] }, tenantId: SYSTEM_TENANT });

      await expect(service.create({ ...REQUEST, roleId: 'role-super' })).resolves.toMatchObject({ id: 'new-user' });

      expect(roleFindUnique).not.toHaveBeenCalled();
    });

    it('human SUPER_ADMIN with no working tenant keeps the membership-less path', async () => {
      withContext({ user: { id: 'u-2', roles: ['SUPER_ADMIN'] } });

      await expect(service.create({ username: 'platform_user', password: 'Password123!', isServiceAccount: false })).resolves.toMatchObject({
        id: 'new-user',
      });
    });

    it('system or bootstrap path with no principal: no guard read', async () => {
      withContext({ tenantId: TENANT });

      await expect(service.create({ ...REQUEST, roleId: 'role-super' })).resolves.toMatchObject({ id: 'new-user' });

      expect(roleFindUnique).not.toHaveBeenCalled();
    });
  });
});
