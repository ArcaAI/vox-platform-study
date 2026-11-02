/**
 * TASK-1139 AC-4 — `UserService.create` writes the assignment through the repository, so its own
 * tier check must look at what the role grants too.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { UserService } from '../user.service';
import { roleGraphClient, seededRole, type GraphRole } from '../../../../authorization/__tests__/seed-role-graph.task1139';

const TENANT = 'tenant-1';
const TENANT_ADMIN = { id: 'ta-1', roles: ['TENANT_ADMIN'] };
const SUPER_ADMIN = { id: 'sa-1', roles: ['SUPER_ADMIN'] };
const SERVICE_ACCOUNT = { id: 'svc-1', clientId: 'alaas', scopes: ['svc:admin:user:write'], roles: [], workingTenantId: TENANT };

const CLONE_OF_SUPER: GraphRole = { id: 'clone', name: 'NOT_SUPER', tenantId: TENANT, isSystemRole: false, parentRoleId: null, policies: seededRole('SUPER_ADMIN').policies };
const CHILD_OF_SUPER: GraphRole = { ...CLONE_OF_SUPER, id: 'child', name: 'CHILD', parentRoleId: seededRole('SUPER_ADMIN').id, policies: [] };

const graph = roleGraphClient([CLONE_OF_SUPER, CHILD_OF_SUPER]);
const names = new Map([CLONE_OF_SUPER, CHILD_OF_SUPER, seededRole('TENANT_ADMIN'), seededRole('DOCTOR')].map((r) => [r.id, r.name]));

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockUserRepository = { create: vi.fn(), findByUsername: vi.fn() };
const mockUserRoleAssignmentRepository = { create: vi.fn() };
const mockUserDepartmentRepository = { create: vi.fn() };
const $transaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work({}));
const mockDatabaseService = {
  baseClient: {
    $transaction,
    role: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({ name: names.get(where.id) })), findMany: graph.role.findMany },
    userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
  },
};

function withContext(context: Record<string, unknown>) {
  mockClsService.get.mockImplementation((key: string) => context[key] ?? null);
}

const REQUEST = { username: 'new_user', password: 'Password123!', isServiceAccount: false, departmentId: 'dep-1' };

describe('TASK-1139 UserService.create tier check', () => {
  let service: UserService;

  beforeEach(() => {
    vi.clearAllMocks();
    withContext({ user: TENANT_ADMIN, tenantId: TENANT });
    mockUserRepository.findByUsername.mockResolvedValue(null);
    mockUserRepository.create.mockResolvedValue({ id: 'new-user', createdAt: new Date(), toObject: () => ({ id: 'new-user' }) });
    mockUserRoleAssignmentRepository.create.mockResolvedValue({ id: 'written', createdAt: new Date(), toObject: () => ({ id: 'written' }) });
    mockUserDepartmentRepository.create.mockResolvedValue({ id: 'dep-link', createdAt: new Date(), toObject: () => ({ id: 'dep-link' }) });
    service = new UserService(
      mockUserRepository as never,
      mockUserRoleAssignmentRepository as never,
      mockUserDepartmentRepository as never,
      { emit: vi.fn() } as never,
      mockClsService as never,
      mockDatabaseService as never,
      { upsertByUserId: vi.fn() } as never,
      { hash: vi.fn(async (pw: string) => `hashed::${pw}`), verify: vi.fn() } as never,
      { getValueWithDefault: vi.fn(<T>(_key: string, value: T): T => value) } as never,
    );
  });

  it.each([
    ['a clone of SUPER_ADMIN under another name', CLONE_OF_SUPER.id],
    ['a role whose parent is SUPER_ADMIN', CHILD_OF_SUPER.id],
  ])('refuses %s, for a tenant admin and a service account, and writes nothing', async (_name, roleId) => {
    await expect(service.create({ ...REQUEST, roleId })).rejects.toBeInstanceOf(ForbiddenException);
    withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT });
    await expect(service.create({ ...REQUEST, roleId })).rejects.toBeInstanceOf(ForbiddenException);
    expect($transaction).not.toHaveBeenCalled();
    expect(mockUserRepository.create).not.toHaveBeenCalled();
    expect(mockUserRoleAssignmentRepository.create).not.toHaveBeenCalled();
  });

  it.each(['TENANT_ADMIN', 'DOCTOR'])('a tenant admin and a service account (OD-1 default) still create a %s user', async (name) => {
    await service.create({ ...REQUEST, roleId: seededRole(name).id });
    withContext({ serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT });
    await service.create({ ...REQUEST, username: 'second_user', roleId: seededRole(name).id });
    expect(mockUserRoleAssignmentRepository.create).toHaveBeenCalledTimes(2);
  });

  it('a human SUPER_ADMIN is unchanged', async () => {
    withContext({ user: SUPER_ADMIN, tenantId: TENANT });
    await service.create({ ...REQUEST, roleId: CLONE_OF_SUPER.id });
    expect(mockUserRoleAssignmentRepository.create).toHaveBeenCalledTimes(1);
  });
});
