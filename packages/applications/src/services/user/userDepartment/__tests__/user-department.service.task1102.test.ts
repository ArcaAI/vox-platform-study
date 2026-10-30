/**
 * TASK-1102 T8 (OD-11 ii) + T9 — department memberships.
 *
 * - Removing the DEFAULT (`isPrimary`) membership when exactly one membership remains promotes
 *   that one; with two or more left nothing is promoted.
 * - Every membership create / update / delete drops the user's cached abilities.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ResourceStatusType, SysEventType } from '@arcaai/domains';
import { UserDepartmentService } from '../user-department.service';

const cls = { get: vi.fn(), set: vi.fn() };
const eventEmitter = { emit: vi.fn() };
const repo = {
  findAll: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateWithVersion: vi.fn(),
  softDelete: vi.fn(),
  restore: vi.fn(),
};
const departmentRepo = { findById: vi.fn(), findAll: vi.fn() };
const databaseService = { baseClient: { userDepartment: { findFirst: vi.fn() } } };
const policyEngine = { invalidateUser: vi.fn() };

function membership(
  overrides: Partial<{ id: string; departmentId: string; isPrimary: boolean; hasChanges: boolean; changes: object; version: number }> = {},
) {
  return {
    id: overrides.id ?? 'ud-1',
    userId: 'user-1',
    departmentId: overrides.departmentId ?? 'dept-1',
    isPrimary: overrides.isPrimary ?? false,
    tenantId: 'tenant-1',
    version: overrides.version ?? 1,
    resourceStatus: ResourceStatusType.ENABLED,
    hasChanges: overrides.hasChanges ?? false,
    changes: overrides.changes ?? {},
    createdAt: new Date('2026-10-30T00:00:00Z'),
    updatedAt: new Date('2026-10-30T00:00:00Z'),
  };
}

vi.mock('@arcaai/domains', async () => {
  const actual = await vi.importActual('@arcaai/domains');
  return {
    ...actual,
    UserDepartmentFactory: {
      CreateUserDepartment: vi.fn((data) => ({ ...data, id: 'ud-new', version: 1, createdAt: new Date(), updatedAt: new Date() })),
    },
  };
});

describe('UserDepartmentService — auto-promote + ability cache (TASK-1102)', () => {
  let service: UserDepartmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    cls.get.mockImplementation((key: string) => {
      if (key === 'user') return { id: 'admin-1' };
      if (key === 'tenantId') return 'tenant-1';
      return null;
    });
    departmentRepo.findById.mockResolvedValue({ id: 'dept-1', tenantId: 'tenant-1' });
    departmentRepo.findAll.mockResolvedValue([]);
    repo.update.mockImplementation((_id: string, entity: unknown) => Promise.resolve(entity));
    service = new UserDepartmentService(
      repo as never,
      departmentRepo as never,
      eventEmitter as never,
      cls as never,
      databaseService as never,
      policyEngine as never,
    );
  });

  describe('unassign (T8)', () => {
    it('promotes the lone remaining membership when the default is removed', async () => {
      const remaining = membership({ id: 'ud-2', departmentId: 'dept-2', isPrimary: false });
      repo.findAll
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: true })]) // findScoped
        .mockResolvedValueOnce([remaining]); // remaining memberships
      repo.softDelete.mockResolvedValue(membership({ id: 'ud-1', isPrimary: true }));

      await service.unassign('ud-1');

      expect(repo.update).toHaveBeenCalledWith('ud-2', expect.objectContaining({ isPrimary: true }));
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        SysEventType.ResourceUpdated,
        expect.objectContaining({ resourceId: 'ud-2', data: expect.objectContaining({ isPrimary: true }) }),
      );
    });

    it('promotes nothing when two or more memberships remain', async () => {
      repo.findAll
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: true })])
        .mockResolvedValueOnce([membership({ id: 'ud-2', departmentId: 'dept-2' }), membership({ id: 'ud-3', departmentId: 'dept-3' })]);
      repo.softDelete.mockResolvedValue(membership({ id: 'ud-1', isPrimary: true }));

      await service.unassign('ud-1');

      expect(repo.update).not.toHaveBeenCalled();
    });

    it('promotes nothing when the removed membership was not the default', async () => {
      repo.findAll.mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: false })]);
      repo.softDelete.mockResolvedValue(membership({ id: 'ud-1' }));

      await service.unassign('ud-1');

      expect(repo.update).not.toHaveBeenCalled();
      expect(repo.findAll).toHaveBeenCalledTimes(1);
    });

    it('invalidates the user abilities', async () => {
      repo.findAll.mockResolvedValueOnce([membership({ id: 'ud-1' })]);
      repo.softDelete.mockResolvedValue(membership({ id: 'ud-1' }));

      await service.unassign('ud-1');

      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });
  });

  describe('setDepartments (T8)', () => {
    it('promotes the lone remaining membership when the reconcile removes the default', async () => {
      repo.findAll
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: true }), membership({ id: 'ud-2', departmentId: 'dept-2' })]) // current
        .mockResolvedValueOnce([]) // demoteExistingPrimaries
        .mockResolvedValueOnce([membership({ id: 'ud-2', departmentId: 'dept-2' })]); // final read-back
      repo.softDelete.mockResolvedValue(membership({ id: 'ud-1', isPrimary: true }));

      const result = await service.setDepartments('user-1', { departmentIds: ['dept-2'] });

      expect(repo.update).toHaveBeenCalledWith('ud-2', expect.objectContaining({ isPrimary: true }));
      expect(result).toEqual([expect.objectContaining({ id: 'ud-2', isPrimary: true })]);
      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });

    it('keeps the lone remaining membership as default when the reconcile names no primary', async () => {
      repo.findAll
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: true }), membership({ id: 'ud-2', departmentId: 'dept-2' })]) // current
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: true })]) // demoteExistingPrimaries
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: false })]); // final read-back
      repo.softDelete.mockResolvedValue(membership({ id: 'ud-2', departmentId: 'dept-2' }));

      const result = await service.setDepartments('user-1', { departmentIds: ['dept-1'] });

      expect(repo.update).toHaveBeenLastCalledWith('ud-1', expect.objectContaining({ isPrimary: true }));
      expect(result).toEqual([expect.objectContaining({ id: 'ud-1', isPrimary: true })]);
    });

    // W4 B5 — the lone membership becomes the default whether or not the user had one before.
    it('W4 B5 — promotes the lone membership even when the user had no default before the reconcile', async () => {
      repo.findAll
        .mockResolvedValueOnce([membership({ id: 'ud-1' }), membership({ id: 'ud-2', departmentId: 'dept-2' })]) // current
        .mockResolvedValueOnce([]) // demoteExistingPrimaries
        .mockResolvedValueOnce([membership({ id: 'ud-1' })]); // final read-back
      repo.softDelete.mockResolvedValue(membership({ id: 'ud-2', departmentId: 'dept-2' }));

      const result = await service.setDepartments('user-1', { departmentIds: ['dept-1'] });

      expect(repo.update).toHaveBeenCalledWith('ud-1', expect.objectContaining({ isPrimary: true }));
      expect(result).toEqual([expect.objectContaining({ id: 'ud-1', isPrimary: true })]);
    });

    it('promotes nothing when two memberships remain after removing the default', async () => {
      repo.findAll
        .mockResolvedValueOnce([
          membership({ id: 'ud-1', isPrimary: true }),
          membership({ id: 'ud-2', departmentId: 'dept-2' }),
          membership({ id: 'ud-3', departmentId: 'dept-3' }),
        ])
        .mockResolvedValueOnce([]) // demoteExistingPrimaries
        .mockResolvedValueOnce([membership({ id: 'ud-2', departmentId: 'dept-2' }), membership({ id: 'ud-3', departmentId: 'dept-3' })]);
      repo.softDelete.mockResolvedValue(membership({ id: 'ud-1', isPrimary: true }));

      await service.setDepartments('user-1', { departmentIds: ['dept-2', 'dept-3'] });

      expect(repo.update).not.toHaveBeenCalled();
    });
  });

  describe('W4 B5 — a lone membership is the default', () => {
    it('assign: a FIRST membership (isPrimary omitted) becomes the default', async () => {
      repo.findAll
        .mockResolvedValueOnce([]) // live duplicate
        .mockResolvedValueOnce([]) // soft-deleted duplicate
        .mockResolvedValueOnce([membership({ id: 'ud-new' })]); // live memberships after the write
      repo.create.mockResolvedValue(membership({ id: 'ud-new' }));

      const result = await service.assign('user-1', { departmentId: 'dept-1' });

      expect(repo.update).toHaveBeenCalledWith('ud-new', expect.objectContaining({ isPrimary: true }));
      expect(result).toMatchObject({ id: 'ud-new', isPrimary: true });
      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });

    it('assign: a SECOND membership joins as non-default', async () => {
      repo.findAll
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: true }), membership({ id: 'ud-new', departmentId: 'dept-2' })]);
      repo.create.mockResolvedValue(membership({ id: 'ud-new', departmentId: 'dept-2' }));

      const result = await service.assign('user-1', { departmentId: 'dept-2' });

      expect(repo.update).not.toHaveBeenCalled();
      expect(result).toMatchObject({ id: 'ud-new', isPrimary: false });
    });

    it('update: demoting the ONLY membership (isPrimary:false) keeps it the default', async () => {
      const target = membership({ id: 'ud-1', isPrimary: true, version: 2 });
      repo.findAll
        .mockResolvedValueOnce([{ ...target, hasChanges: true, changes: { isPrimary: false } }]) // findScoped
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: false, version: 3 })]); // live memberships after the write
      repo.updateWithVersion.mockResolvedValue(membership({ id: 'ud-1', isPrimary: false, version: 3 }));

      const result = await service.update('ud-1', { isPrimary: false, expectedVersion: 2 });

      expect(repo.update).toHaveBeenCalledWith('ud-1', expect.objectContaining({ isPrimary: true }));
      expect(result).toMatchObject({ id: 'ud-1', isPrimary: true });
      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });

    it('update: demoting one of two memberships promotes nothing', async () => {
      const target = membership({ id: 'ud-1', isPrimary: true, version: 2 });
      repo.findAll
        .mockResolvedValueOnce([{ ...target, hasChanges: true, changes: { isPrimary: false } }])
        .mockResolvedValueOnce([membership({ id: 'ud-1', isPrimary: false, version: 3 }), membership({ id: 'ud-2', departmentId: 'dept-2' })]);
      repo.updateWithVersion.mockResolvedValue(membership({ id: 'ud-1', isPrimary: false, version: 3 }));

      const result = await service.update('ud-1', { isPrimary: false, expectedVersion: 2 });

      expect(repo.update).not.toHaveBeenCalled();
      expect(result).toMatchObject({ id: 'ud-1', isPrimary: false });
    });
  });

  describe('ability cache (T9)', () => {
    it('invalidates on assign', async () => {
      repo.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
      repo.create.mockResolvedValue(membership({ id: 'ud-new' }));

      await service.assign('user-1', { departmentId: 'dept-1' });

      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });

    it('invalidates on update', async () => {
      const target = membership({ id: 'ud-1', isPrimary: false, hasChanges: true, changes: { isPrimary: true }, version: 2 });
      repo.findAll.mockResolvedValueOnce([target]).mockResolvedValueOnce([]);
      repo.updateWithVersion.mockResolvedValue(membership({ id: 'ud-1', isPrimary: true, version: 3 }));

      await service.update('ud-1', { isPrimary: true, expectedVersion: 2 });

      expect(policyEngine.invalidateUser).toHaveBeenCalledWith('user-1');
    });
  });
});
