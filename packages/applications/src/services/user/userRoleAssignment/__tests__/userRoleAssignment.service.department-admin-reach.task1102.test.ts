/**
 * TASK-1102 W4 F-C (C2b) — `scopeOverrides.departmentIds` is accepted only on a role that reaches the
 * `department-admin-manage` policy (directly or through its parent chain): the same rule the
 * department-admin guard and the ability context apply. On any other role a non-empty list is a 400
 * and nothing is written.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceStatusType } from '@arcaai/domains';
import { ArgumentInvalidException, DataNotFoundException } from '@arcaai/exceptions';
import { UserRoleAssignmentService } from '../userRoleAssignment.service';

const TENANT = 'tenant-1';

const ROLE_GRAPH: Record<string, { id: string; parentRoleId: string | null; RolePolicies: Array<{ Policy: { name: string } }> }> = {
  'role-dept-admin': { id: 'role-dept-admin', parentRoleId: null, RolePolicies: [{ Policy: { name: 'department-admin-manage' } }] },
  'role-clone': { id: 'role-clone', parentRoleId: null, RolePolicies: [{ Policy: { name: 'department-admin-manage' } }] },
  'role-child': { id: 'role-child', parentRoleId: 'role-dept-admin', RolePolicies: [] },
  'role-doctor': { id: 'role-doctor', parentRoleId: null, RolePolicies: [{ Policy: { name: 'doctor-access' } }] },
};

const cls = { get: vi.fn(), set: vi.fn() };
const eventEmitter = { emit: vi.fn() };
const repository = {
  findById: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  restore: vi.fn(),
  update: vi.fn(),
};
const databaseService = {
  baseClient: {
    role: { findUnique: vi.fn(), findMany: vi.fn() },
    department: { findMany: vi.fn() },
    userRoleAssignment: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  },
};
const policyEngine = { invalidateUser: vi.fn() };

function entity(roleId: string, id = 'ura-1') {
  const value = {
    id,
    userId: 'user-1',
    roleId,
    tenantId: TENANT,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-30T00:00:00Z'),
    hasChanges: false,
    changes: {},
    toObject: vi.fn(() => ({ id, userId: 'user-1', tenantId: TENANT })),
  };
  return value;
}

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  return {
    ...actual,
    UserRoleAssignmentFactory: {
      CreateUserRoleAssignment: vi.fn((data) => ({ ...data, id: 'ura-new', toObject: () => ({ id: 'ura-new' }) })),
    },
  };
});

describe('UserRoleAssignmentService — departmentIds only on a department-admin role (W4 C2b)', () => {
  let service: UserRoleAssignmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    cls.get.mockImplementation((key: string) => {
      if (key === 'user') return { id: 'admin-1', roles: [] };
      if (key === 'tenantId') return TENANT;
      return null;
    });
    repository.findFirst.mockRejectedValue(new DataNotFoundException('UserRoleAssignment', 'none'));
    databaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'WHATEVER' });
    databaseService.baseClient.role.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ROLE_GRAPH[id]).filter(Boolean),
    );
    databaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([]);
    databaseService.baseClient.userRoleAssignment.findUnique.mockResolvedValue({ scopeOverrides: null });
    databaseService.baseClient.userRoleAssignment.update.mockResolvedValue({});
    databaseService.baseClient.department.findMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(where.id.in.map((id) => ({ id }))),
    );
    service = new UserRoleAssignmentService(
      repository as never,
      eventEmitter as never,
      cls as never,
      databaseService as never,
      undefined,
      policyEngine as never,
    );
  });

  describe('create', () => {
    it('refuses departmentIds on a role that does not reach the department-admin policy (400, nothing written)', async () => {
      await expect(service.create({ userId: 'user-1', roleId: 'role-doctor', scopeOverrides: { departmentIds: ['d-1'] } })).rejects.toThrow(
        ArgumentInvalidException,
      );

      expect(repository.create).not.toHaveBeenCalled();
      expect(databaseService.baseClient.userRoleAssignment.update).not.toHaveBeenCalled();
      expect(policyEngine.invalidateUser).not.toHaveBeenCalled();
    });

    it('accepts departmentIds on a CLONE of DEPARTMENT_ADMIN', async () => {
      repository.create.mockResolvedValue(entity('role-clone', 'ura-new'));

      await service.create({ userId: 'user-1', roleId: 'role-clone', scopeOverrides: { departmentIds: ['d-1'] } });

      expect(databaseService.baseClient.userRoleAssignment.update).toHaveBeenCalledWith({
        where: { id: 'ura-new' },
        data: { scopeOverrides: { departmentIds: ['d-1'] } },
      });
    });

    it('accepts departmentIds on a CHILD role of DEPARTMENT_ADMIN', async () => {
      repository.create.mockResolvedValue(entity('role-child', 'ura-new'));

      await expect(service.create({ userId: 'user-1', roleId: 'role-child', scopeOverrides: { departmentIds: ['d-1'] } })).resolves.toBeDefined();
    });

    it('accepts an empty list on any role (it names no department)', async () => {
      // A SUPER_ADMIN, so that the role-tier check, which reads the graph for anyone else, stays out of this.
      cls.get.mockImplementation((key: string) => {
        if (key === 'user') return { id: 'admin-1', roles: ['SUPER_ADMIN'] };
        if (key === 'tenantId') return TENANT;
        return null;
      });
      repository.create.mockResolvedValue(entity('role-doctor', 'ura-new'));

      await expect(service.create({ userId: 'user-1', roleId: 'role-doctor', scopeOverrides: { departmentIds: [] } })).resolves.toBeDefined();
      expect(databaseService.baseClient.role.findMany).not.toHaveBeenCalled();
    });

    it('fails closed when the role graph cannot be read', async () => {
      databaseService.baseClient.role.findMany.mockRejectedValue(new Error('db down'));

      await expect(service.create({ userId: 'user-1', roleId: 'role-dept-admin', scopeOverrides: { departmentIds: ['d-1'] } })).rejects.toThrow(
        'db down',
      );
      expect(repository.create).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('refuses departmentIds when the assignment role does not reach the department-admin policy (400)', async () => {
      repository.findById.mockResolvedValue(entity('role-doctor'));

      await expect(service.update('ura-1', { scopeOverrides: { departmentIds: ['d-1'] } })).rejects.toThrow(ArgumentInvalidException);

      expect(databaseService.baseClient.role.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['role-doctor'] } } }));
      expect(databaseService.baseClient.userRoleAssignment.update).not.toHaveBeenCalled();
      expect(policyEngine.invalidateUser).not.toHaveBeenCalled();
    });

    it('accepts departmentIds when the assignment role reaches it', async () => {
      repository.findById.mockResolvedValue(entity('role-dept-admin'));

      await service.update('ura-1', { scopeOverrides: { departmentIds: ['d-2'] } });

      expect(databaseService.baseClient.userRoleAssignment.update).toHaveBeenCalledWith({
        where: { id: 'ura-1' },
        data: { scopeOverrides: { departmentIds: ['d-2'] } },
      });
    });
  });
});
