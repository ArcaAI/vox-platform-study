/**
 * TASK-1102 T9 (D-W0-1 c) — role assignments carry a department admin's departments in
 * `scopeOverrides.departmentIds`.
 *
 * - every id written is checked against the tenant's LIVE departments (foreign or unknown → 400,
 *   nothing written);
 * - the write merges into the existing `scopeOverrides` JSON (other keys are kept);
 * - every create / update / delete drops the user's cached abilities (`invalidateUser`), so a
 *   change does not wait out the 300 s TTL.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceStatusType, SysEventType } from '@arcaai/domains';
import { ArgumentInvalidException, DataNotFoundException } from '@arcaai/exceptions';
import { UserRoleAssignmentService } from '../userRoleAssignment.service';

const TENANT = 'tenant-1';

const cls = { get: vi.fn(), set: vi.fn() };
const eventEmitter = { emit: vi.fn() };
const repository = {
  findById: vi.fn(),
  findFirst: vi.fn(),
  findAll: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  restore: vi.fn(),
  update: vi.fn(),
  softDelete: vi.fn(),
};
const databaseService = {
  baseClient: {
    role: { findUnique: vi.fn(), findMany: vi.fn() },
    department: { findMany: vi.fn() },
    userRoleAssignment: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  },
};
const policyEngine = { invalidateUser: vi.fn() };

function entity(overrides: Partial<{ id: string; userId: string; tenantId: string; hasChanges: boolean; changes: Record<string, unknown> }> = {}) {
  const value = {
    id: overrides.id ?? 'ura-1',
    userId: overrides.userId ?? 'user-1',
    roleId: 'role-dept-admin',
    tenantId: overrides.tenantId ?? TENANT,
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-30T00:00:00Z'),
    hasChanges: overrides.hasChanges ?? false,
    changes: overrides.changes ?? {},
    toObject: vi.fn(),
  };
  value.toObject.mockReturnValue({ id: value.id, userId: value.userId, tenantId: value.tenantId });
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

describe('UserRoleAssignmentService — departmentIds + ability cache (TASK-1102)', () => {
  let service: UserRoleAssignmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    cls.get.mockImplementation((key: string) => {
      if (key === 'user') return { id: 'admin-1', roles: [] };
      if (key === 'tenantId') return TENANT;
      return null;
    });
    repository.findFirst.mockRejectedValue(new DataNotFoundException('UserRoleAssignment', 'none'));
    databaseService.baseClient.role.findUnique.mockResolvedValue({ name: 'DEPARTMENT_ADMIN' });
    // W4 C2b: departmentIds are accepted only on a role reaching the department-admin policy.
    databaseService.baseClient.role.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({
        id,
        parentRoleId: null,
        RolePolicies: id === 'role-dept-admin' ? [{ Policy: { name: 'department-admin-manage' } }] : [],
      })),
    );
    databaseService.baseClient.userRoleAssignment.findMany.mockResolvedValue([]);
    databaseService.baseClient.userRoleAssignment.findUnique.mockResolvedValue({ scopeOverrides: null });
    databaseService.baseClient.userRoleAssignment.update.mockResolvedValue({});
    databaseService.baseClient.department.findMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(where.id.in.filter((id) => id.startsWith('d-')).map((id) => ({ id }))),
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
    it('validates departmentIds against the tenant live departments and writes them', async () => {
      repository.create.mockResolvedValue(entity({ id: 'ura-new' }));

      await service.create({ userId: 'user-1', roleId: 'role-dept-admin', scopeOverrides: { departmentIds: ['d-1', 'd-2', 'd-1'] } });

      expect(databaseService.baseClient.department.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: ['d-1', 'd-2'] }, tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED } }),
      );
      expect(databaseService.baseClient.userRoleAssignment.update).toHaveBeenCalledWith({
        where: { id: 'ura-new' },
        data: { scopeOverrides: { departmentIds: ['d-1', 'd-2'] } },
      });
      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });

    it('refuses an unknown or foreign department id with 400 and writes nothing', async () => {
      await expect(
        service.create({ userId: 'user-1', roleId: 'role-dept-admin', scopeOverrides: { departmentIds: ['d-1', 'foreign-dept'] } }),
      ).rejects.toThrow(ArgumentInvalidException);

      expect(repository.create).not.toHaveBeenCalled();
      expect(databaseService.baseClient.userRoleAssignment.update).not.toHaveBeenCalled();
      expect(policyEngine.invalidateUser).not.toHaveBeenCalled();
    });

    it('invalidates the user abilities on a plain create, without reading departments', async () => {
      repository.create.mockResolvedValue(entity({ id: 'ura-new' }));

      await service.create({ userId: 'user-1', roleId: 'role-doctor' });

      expect(databaseService.baseClient.department.findMany).not.toHaveBeenCalled();
      expect(databaseService.baseClient.userRoleAssignment.update).not.toHaveBeenCalled();
      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });

    it('invalidates the user abilities when a soft-deleted assignment is restored', async () => {
      repository.findFirst.mockResolvedValue(entity({ id: 'ura-old' }));
      repository.restore.mockResolvedValue(entity({ id: 'ura-old' }));

      await service.create({ userId: 'user-1', roleId: 'role-dept-admin', scopeOverrides: { departmentIds: ['d-1'] } });

      expect(databaseService.baseClient.userRoleAssignment.update).toHaveBeenCalledWith({
        where: { id: 'ura-old' },
        data: { scopeOverrides: { departmentIds: ['d-1'] } },
      });
      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });
  });

  describe('update', () => {
    it('writes departmentIds alone, keeping the other scopeOverrides keys, and broadcasts ResourceUpdated', async () => {
      repository.findById.mockResolvedValue(entity({ id: 'ura-1' }));
      databaseService.baseClient.userRoleAssignment.findUnique.mockResolvedValue({
        scopeOverrides: { excludedPolicies: ['p-1'], departmentIds: ['d-old'] },
      });

      await service.update('ura-1', { scopeOverrides: { departmentIds: ['d-2'] } });

      expect(repository.update).not.toHaveBeenCalled();
      expect(databaseService.baseClient.userRoleAssignment.update).toHaveBeenCalledWith({
        where: { id: 'ura-1' },
        data: { scopeOverrides: { excludedPolicies: ['p-1'], departmentIds: ['d-2'] } },
      });
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        SysEventType.ResourceUpdated,
        expect.objectContaining({ resourceId: 'ura-1', data: { scopeOverrides: { departmentIds: ['d-2'] } } }),
      );
      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });

    it('validates against the assignment tenant and refuses a foreign id with 400', async () => {
      repository.findById.mockResolvedValue(entity({ id: 'ura-1' }));

      await expect(service.update('ura-1', { scopeOverrides: { departmentIds: ['x-foreign'] } })).rejects.toThrow(ArgumentInvalidException);

      expect(databaseService.baseClient.department.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ tenantId: TENANT }) }),
      );
      expect(databaseService.baseClient.userRoleAssignment.update).not.toHaveBeenCalled();
      expect(policyEngine.invalidateUser).not.toHaveBeenCalled();
    });

    it('still refuses an empty update', async () => {
      repository.findById.mockResolvedValue(entity({ id: 'ura-1' }));

      await expect(service.update('ura-1', {})).rejects.toThrow('No changes to write to.');
    });

    it('invalidates both the old and the new user when the assignment moves to another user', async () => {
      const row = entity({ id: 'ura-1', userId: 'user-1' });
      repository.findById.mockResolvedValue(row);
      repository.update.mockImplementation(() => Promise.resolve({ ...row, userId: 'user-2' }));
      // `updateEntity` assigns through the entity; emulate the change tracking.
      Object.defineProperty(row, 'hasChanges', { get: () => row.userId !== 'user-1' });

      await service.update('ura-1', { userId: 'user-2' });

      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-2');
    });
  });

  describe('deleteById', () => {
    it('invalidates the user abilities', async () => {
      repository.softDelete.mockResolvedValue(entity({ id: 'ura-1', userId: 'user-1' }));

      await service.deleteById('ura-1');

      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });
  });
});
